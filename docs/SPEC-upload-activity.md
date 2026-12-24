# Upload activity · V1

**Approved baseline after council round 3 (2026-12-09). Council approved the D2 batch revision on 2026-12-10 after round 5.** The baseline follows [D1](decisions.md#uploads-in-the-background) and the [Uploads 2 amendments](#8-amendments). The batch revision follows the owner's [choice of mockup D2](decisions.md#owner-decisions-2026-12-09). Council approved the amended draft identity, receipt reuse and dispatch capacity rules on 2026-12-11. The owner subsequently superseded the local time limit for ToAPIs receipts without an expiry field. Council approved the [reuse amendment](#open-batches-and-hosted-copies) on 2026-12-11.

A creator attaches local images, and with [Uploads 2](SPEC-uploads-2.md) video and audio clips, to edit, reference and frame modes. Today they wait for each file to be cleaned before Review, then see a phase label and no figure while Siluet uploads it. A second Poyo.ai job is refused with "Upload busy · nothing sent", and one slow or failed upload ends the job. After this spec:

- the creator sees each file's progress on both legs;
- they can press Queue while files are still being prepared;
- they follow jobs from any studio page, grouped by the unchanged draft that created them;
- jobs in the same batch share a file's usable hosted copy, and a waiting job can leave the upload line;
- a failed upload is retried where that is safe;
- every failed attempt leaves a redacted record they can send to the provider's support.

## Terms

- **Leg A** runs from the tab to the Siluet server: the file is sent, then staged as a cleaned private copy. It needs the tab.
- **Leg B** runs from the Siluet server to the provider: each file is uploaded to the provider's file hosting after Queue. It runs in the background.
- **Attempt.** One upload POST for one file. A file has up to 6 sent attempts: the first and 5 retries ([§5](#retries)).
- **Line.** The queue of claimed upload work waiting for a provider slot and, when needed, the shared dispatch buffer.
- **Hold.** A provider-wide time before which no upload starts, set by `Retry-After`, `X-RateLimit-*` or a Poyo.ai `429` ([§5](#delays-and-holds)).
- **Submission.** The one generation, edit or video request. It is never retried.

Both legs are format-agnostic. [Uploads 2](SPEC-uploads-2.md) owns format-specific preparation, body limits, the declared `Content-Length` and receive deadlines. This spec supplies byte progress on Leg A and the upload ceiling, line, retries and sharing rules on Leg B.

## 1. Progress

### Leg A: tab to server

Each file slot shows one phase at a time.

| Phase | Shown | Figure |
| --- | --- | --- |
| Waiting | "Waiting · file 2 of 3". The tab already prepares one file at a time. | none |
| Sending | "Sending to Siluet" | bytes sent of total, once the send has run for 500 ms |
| Awaiting the staging reply | "Waiting for Siluet" once the browser finishes sending. The reply reports the staging outcome. | indeterminate |
| Siluet busy | "Waiting for Siluet". Another preparation holds the server's single preparation slot (or, with Uploads 2, its receive permit), and the tab retries as it does today. | none |
| Ready | "Cleaned copy ready." or "File checked · Not cleaned." | none |

**Byte progress uses `XMLHttpRequest`.** `fetch` reports no upload progress. Streaming a `fetch` request body needs HTTP/2 or later, and Chrome rejects a streaming request over HTTP/1.x. Siluet serves plain HTTP/1.1 on a numeric loopback address (`scripts/start.ts:56-57`). XHR's `upload` object fires `progress` events with `loaded`, `total` and `lengthComputable` in every engine. A `File` body gives the request its `Content-Length`, so the total is known before the first byte. Over loopback a 16 MiB image finishes in milliseconds, which is why the figure waits 500 ms. Multi-megabyte clips make it worth having.

**XHR stays inside the sign-in wrapper.** Move every rule of `authenticated-fetch.ts` into a transport-neutral core in `src/lib/shared/owner/`. A `fetch` sender and an XHR sender both use it, so nothing implements the rules twice. The rules:

- the bearer header and session pinning;
- one resend on the hook's `invalid_token`, and the `x-siluet-bearer` successor swap;
- abort on session remount, and no send once `client.leaving` is set;
- `recoveryRequired` from a response, including across a remount, and `client.recovered()` after a good response;
- the error contract: wrapper failures are `TypeError`, and the caller's own abort is an `AbortError`.

The XHR sender sets `Authorization` with `setRequestHeader`, forwards the abort signal to `xhr.abort()` and returns the status, headers and body to the core. It rejects with the same `AbortError` or `TypeError` as `fetch`, including for a signal already aborted before the send or the resend. A resend after `invalid_token` sends the whole `File` again, and the slot shows "Sending again". Same-origin XHR cannot leave out cookies. Siluet never reads a cookie ([D1](decisions.md#browser-credential)), and the staging route must keep ignoring `Cookie`.

Tab close, `pagehide` and the `keepalive` discard still release unclaimed stages.

### Leg B: server to provider

The dispatcher counts the file bytes the transfer reads from the multipart body in `pull()`, and reports them through an `onSent(bytes)` callback. The multipart prefix moves from `start()` to the first `pull()` (`transfer.ts:51-53`), so nothing is produced before Bun asks for it. Pulls run ahead of the wire by the kernel send buffer and Bun's own buffering, several MiB: in a loopback test, 8.7 MiB of a 16 MiB body had been pulled while the receiver had read much less. The figure is therefore approximate and labelled so: "About 12.4 of 30.0 MB sent". Once the whole body has been produced, the bar becomes indeterminate and reads "Finishing upload to {provider}". Events record the same count as `bytesRead`, bytes read by the transfer, never as bytes received.

Progress lives in one per-installation in-memory map, `src/lib/server/services/file-edit/upload-progress.ts`. Each entry is keyed by batch, distinct file and copy number and holds the file position, bytes read and total, attempt, wait kind and end time, and whether the receipt is pending. Each transfer is counted once. A terminal phase clears the entry, and restart loses it.

## 2. Queue when ready

The creator can accept the terms while files are still being prepared, and the tab queues them when the files are ready. The tab must stay open until preparation ends. After that, Leg B runs in the background.

**Provisional Review.** Review is enabled while a file slot is in Leg A. Two identities meet here. Each attached file has its own **staging draft**, an opaque ID (`local-copy.svelte.ts:144`), and the composer holds the ordered slots. `/image/file-review` and `/video/file-review` accept a pending slot as `{kind: "pending", draft, generation}`, where `draft` is the staging draft. The tab numbers each preparation of an attached file with a `generation`, a positive integer that increases within that staging draft. A `busy` or `invalid_token` resend keeps the generation. Any other re-preparation in the same staging draft, such as a renewal, takes a new, higher one. The staging route validates it, scoped to owner, session and staging draft, records it in the stage descriptor, and refuses a stage whose generation does not exceed that staging draft's high-water mark. The mark advances only when a stage is published, and expiry never lowers it. A discard, including the one after a failure or a lost staging response, retires the staging draft: it never stages again, and the file continues in a new one. Review answers with `provisional: true`, the terms it can compute and a signed provisional token. The token carries the [acceptance terms](#acceptance-terms) digest, a 15-minute deadline and the slot binding: each staged slot keeps its stage identity and digest, as in today's Review, and each pending file slot position is bound to its (staging draft ID, generation). URL positions stay bound by their exact-URL terms. Each pending slot shows its Leg A phase in place of the preview.

A pending file can affect two kinds of term.

- **Terms the creator must see before accepting.** A file-dependent price, such as Ideogram's `auto` size tier that follows the source area; a ratio that follows reference 1, or the starting frame under G15, when the creator has not chosen one; and any statement that embeds the staged width × height. That last group covers input-following and shape-checked starting frames: G8c, and G11b Mini local starting frames (`src/lib/server/services/queue/derived-video/review.ts:129,146,158`). The exact number of distinct uploads is unresolved while any pending slot could match another slot's digest, since G8c and G8d merge identical stages; when that count could change a signed upload count or a price, it is such a term. If any such term depends on a pending file, Review names it and offers **Review when ready** instead of Queue. When the files are ready, the tab opens the final Review.
- **Final validations.** The provider byte limit, digest uniqueness, a distinct-upload count that affects no signed term (and so stays out of the [acceptance terms](#acceptance-terms)), and refusals can only veto an accepted intent, never change what was accepted. They do not block Queue when ready.

Otherwise the Queue button reads **Queue when ready**, and the usual consent controls apply. A pending slot's preparation label is provisional: with cleaning on it reads "Cleaned; re-encoded if rotated", and the signed text already carries the rotation disclosure. With cleaning off it reads "Not cleaned".

**Intent.** The click stores the intent in tab memory only: the provisional token, the accepted flags and the composer revision. The slot and the activity strip read "Preparing files · will queue when ready", and `beforeunload` asks before the page is left. The intent is cancelled, with "Queue cancelled · the draft changed" or the preparation failure, when:

- the composer draft changes in any way, including prompt, options, slots, order, a replaced file, provider, model, the cleaning setting or the key;
- the page is left;
- a file fails preparation, or is prepared again under a new generation or staging draft;
- the creator presses Cancel;
- the provisional token expires.

**Auto-queue.** When the last copy stages, the tab first runs an explicit Review. Like any explicit Review, it renews the stages and issues the final token. If the final Review answers with a refusal, the intent is cancelled, zero bytes are sent, and Review shows that refusal. Otherwise the tab posts the matching `file-queue` route with the final token, `whenReady: <provisional token>` and the accepted flags.

The server runs the durable replay lookup first, so an identical Retry returns the original job even after the provisional token expires or Siluet restarts. Then it checks the provisional token:

- its signature, owner and session;
- its 15-minute deadline;
- the slot mapping: every slot that was ready names the same immutable stage identity and digest, though the final Review may have renewed its lease; every pending file slot position's (staging draft ID, generation) matches the stage descriptor the final token carries in that position. The final token binds each file slot position to its stage identity and (staging draft ID, generation). The tuple applies to file slots only; URL positions stay bound by their exact trimmed URL terms.

Both tokens' acceptance-term digests are compared by one function, `acceptanceTerms`. On a match, the claim proceeds as a normal Queue and, at first claim, runs the normal exact-stage checks on the final token. On a mismatch, it answers `changed` with the changed categories and claims nothing. The tab then shows the final Review with "The final terms differ from what you accepted: {price, disclosure, …}". Queue then needs a normal click. Zero bytes leave the installation before a successful claim.

### Acceptance terms

Both digests cover exactly these terms. Any difference is a mismatch.

1. Provider, credential revision, exact model ID, route, operation and contract key.
2. The canonical request: the prompt and every option value after composer resolution. Also the slot count, order, kinds and roles, and each exact trimmed URL. The number of distinct uploads enters only when it affects a signed term, the upload count or a price; otherwise it is left out and checked only as a final validation that can veto. A pending slot and a staged slot canonicalize to the same file kind.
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
5. The disclosure version and every signed disclosure statement, including the retry statement in [§5](#what-a-retry-means). For cleaned slots, `acceptanceTerms` hashes the canonical cleaned statement, the provisional one that covers rotation, whether or not a file was re-encoded. `originalRotationNote` (`file-edit.ts:185-190`), shown with cleaning off, stays as signed, so an original that turns out rotated without that warning is a mismatch.
6. The cleaning setting and its revision, and each file slot's preparation class: cleaned or Not cleaned. Re-encoding for rotation is not a class.
7. The [D2 batch target and upload plan](#open-batches-and-hosted-copies), including any authorized first transfer or replacement.

The terms leave out each file's digest, size, MIME, handle, deadline and preview. That is the narrow amendment to "Review binds the exact bytes": the creator accepts the prepared copies of the files they attached, under the same terms, without previewing them. Final validations and a provider cooldown are not terms. They refuse at Queue as today.

### Open batches and hosted copies

**Draft identity.** Each live composer instance has one open batch at most. Bind it server-side to the owner, session and composer instance. Compare the current and last claimed draft fingerprints in memory. Each covers the resolved provider and credential revision, model, route, operation, contract, prompt, options (including output count), cleaning revision and all ordered input roles and values. Bind a URL by its exact trimmed string and a file by its attachment identity and verified prepared bytes, kind and profile.

The composer revision advances on every edit and invalidates unused Review and Queue-when-ready intents. After exact replay, the server refuses a first claim older than the latest authenticated revision it has seen for that composer. Undoing an edit before a different draft claims keeps the open batch if those values match again. It still requires a fresh Review. A successful claim for a different resolved draft closes the previous batch to new claims. Another tab, a reopened composer, a credential or contract change, the end of the session (sign-out, expiry or revocation), or a server restart requires a new batch. Existing claims retain their authorized copies in memory until they settle or the applicable deadline passes, subject to shutdown and credential rules. Completion of its jobs or expiry of a hosted copy leaves an unchanged draft open. The grouping includes text and URL-only jobs. The shipped Seedream request-count flow keeps its [own dispatch contract](SPEC-live-image-batches.md#d2-draft-batches).

**File slots.** Preserve every ordered slot, including repeated positions where the operation allows them. Within a batch, map each verified distinct file to its first compatible slot by digest, size, MIME and upload contract, including any role that affects the transfer. Reuse never grants access to another batch or makes a previously invalid slot valid. Keep numbered copies per distinct file and record which copy each job was assigned and which it used at submission. A later fresh claim may share an eligible copy in progress or stored. A fresh Review can authorize a replacement for an expired, failed, or cancelled ungranted copy, or for a confirmed receipt eligible only for its initiating job. A verified provider failure identifying one assigned copy as unreadable also retires that copy for subsequent use. For example, Seedance 2.5 video edit can attribute `reference_media_unreadable` to its sole source. An ambiguous refusal or uncertain model outcome leaves the copy eligible, even if its URL has stopped working. To authorize a fresh upload in this case, the creator can reopen the composer and review a new batch. No failure retries the submission. Record which condition required the replacement. A waiter cannot use a first-use-only receipt or inherit consent for a replacement. Other usable copies are reused. Only a confirmed, usable receipt can supply a hosted URL to a job.

**Reuse eligibility.** A usable provider expiry in the receipt sets the reuse deadline for that copy. Review, reuse and job completion never extend it. Every copy still has to pass the operation's receipt checks. Poyo.ai documents 72-hour availability and supplies an expiry, including its documented suffix-less UTC form. A missing or malformed Poyo.ai expiry limits the receipt to its initiating job if the operation permits first use. A malformed or zone-less ToAPIs expiry also limits the receipt to an eligible initiating job.

ToAPIs documents reuse of image, video and audio upload URLs and account file retention in whole days with a 30-day default. It gives no minimum URL lifetime. An otherwise usable ToAPIs receipt with no expiry field stays eligible for the same resolved draft while the batch is open, until a verified provider failure retires that copy under the file-slot rule above. Siluet sets no local age limit, probes no URL and makes no account-retention read. [Owner decision](decisions.md#owner-decisions-2026-12-09) · [Provider evidence](#evidence)

**Before Generate and at claim.**

- Beside Generate, show the expected batch and uploads. For example, “Adds job 4 to this batch. It reuses both uploads.” Identify first uploads, replacements and in-progress copies. Every Generate opens a fresh Review with the current quote, disclosures, upload plan and consent.
- For a reused ToAPIs copy without an expiry field, Review shows a display-only copy status, such as “Reusing this upload · No expiry supplied by ToAPIs”. Explain that if ToAPIs reports the copy unusable, another upload needs fresh Review and consent. For a planned ToAPIs replacement, Review identifies the copy and why it needs replacing, discloses the unknown upload cost, and requires acceptance of that cost. Sign the replacement authority and its cost disclosure. Never replace a copy automatically.
- Sign the batch target, copy numbers and transfer authorization for each file. A changed target, different copy or newly required transfer returns changed terms at first Queue, with a new Review for a fresh click and zero provider traffic for that claim. Check exact replay before re-evaluating the batch, stages or deadlines.
- Concurrent first claims for the same resolved draft may converge on one batch and one planned copy per file if the remaining terms match. A reservation and its stored receipt hash alike when their copy number and consented transfer permission match. Keep that permission fixed through receipt. Progress wording and the previewed job ordinal stay out of the signed terms.
- A provisional Review may bind a new batch and copy 1 for each pending attachment slot. When two slots resolve to the same compatible file, project that copy number and authorization back onto both slots. They share one transfer if every signed count, price, disclosure and per-slot permission still matches. Compare the ordered per-slot plans in both digests. Re-preparation in an existing batch, a changed signed count or existing copy number, or a new replacement authorization requires **Review when ready** and a fresh click.

**Local copies.** Keep an attached stage under its existing 15-minute idle lease and scratch quota. Queue and provider activity do not renew it. Each admitted upload retains custody of its required stages through its bounded work. Release that custody when the work settles, keeping only the composer's still-valid lease, if any. If a stage has expired, prepare the same attached file again before a fresh Review, or ask the creator to reattach it if the tab lacks the file. Re-preparing the same attachment to identical bytes under a renewed handle keeps the batch. Different prepared bytes or reattaching a missing file starts a new batch and the preview says so. Revalidate exact stages and the reviewed request even when all hosted copies are reusable. Keep only open batches’ current reusable receipts and copies still needed by live claims in memory. Drop a hosted URL when neither reason applies. URL-only batches have no file slots or upload phase.

## 3. Activity

**Transport: polling a small endpoint.** `GET /activity` returns this installation's active work from the progress map and a bounded read of the jobs. A waiting Save counts only if automatic Save could read its key. It reads no Gallery list or history, unlike the Jobs load.

- **Authentication.** The hook admits it with the read-only `studio.access.peek(bearer)`, as it does `/owner/session` (`admission.ts:118-121`). A poll never refreshes `last_activity`, so the 7-day idle timeout still ends an unattended session. An unauthenticated request gets the ordinary 401 and no activity data.
- **Writes.** A poll writes nothing of its own. It passes the request gate every request passes, which fails closed on an inconsistent security state by recording `recovery_required`. If the gate was closed at startup, the first request it admits, a poll included, also starts the deferred startup recovery.
- **Caching.** `/activity` gets `private, no-store` from the hook's `cacheControl` (`cache-control.ts`), its only source.
- **Active.** An item is work Siluet is doing now: a submission, an upload, a status read due in the job's current read span, or a Save that is due, claimed or in backoff. A tracked job that is resting between spans, paused or manual is not an item, or it would hold the 1 s cadence through each 5-minute pause. Jobs still lists it. `since` and each recent time are when the job entered that phase or ending, not its last status read. A Save that fails is a recent `failed`. A Gallery removal is no ending.
- **One poller per tab.** A shared poller serves the strip and Jobs, and pauses while the tab is hidden.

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

**Response.** Group before applying the 20-active-item limit. `items` contains the following shapes in slice 2. `overflow` counts the active groups that did not fit.

- A standalone job carries `job`, `provider`, `kind` (`image` or `video`), `name` (the model's display name), `since` (the phase start), and `phase` (`submitting`, `tracking` or `saving`). A tracking job may also carry provider-reported `progress` from 0 to 100 inclusive. A job with file slots carries `hasUploads: true`.
- A standalone job uploading files carries the same identity and time fields, `phase` (`queued`, `uploading` or `submitting`), `files` (the number of files), `ahead` (entries ahead in the upload line, currently `null`), and the current file's `position`, `sent`, `total`, `attempt`, `wait` (`line`, `window`, `hold`, `backoff` or `null`), `waitUntil` and `confirming`. All seven current-file fields are `null` when no file is selected for progress.
- A Seedream dispatch carries `dispatch`, `provider`, `name`, `since` (the dispatch start), `requests` (the total request count), and `members`. Each active member carries `job`, `since` (its phase start), `phase` (`submitting`, `tracking` or `saving`), `position` (the request number) and `attempt`. A dispatch can be waiting before it has active members.

Return up to 20 `recent` terminal transitions from the last 10 minutes. Each carries `name`, `phase` and `time`. A job ending carries `job` and, for a dispatch member, `dispatch`, `position` and `attempt`. Its phase is `saved`, `completed`, `failed` or `uncertain`. A `stopped` ending identifies the dispatch with `dispatch`. A failed Save may carry `saveFailure` (`download-failed`, `unsupported` or `webm`). A saved set may carry an opaque `setRevision` that changes with each committed publication, even when two publications share a timestamp. The strip and Jobs compare revisions for equality.

Slice 4 adds D2 groups with the batch or standalone job ID and link target, provider, kind, model display name and job counts by phase. A current shared upload or shared upload ending names its numbered `copy`. Return figures for at most 20 active members per group in claim order. Its indexed group and member projections maintain totals as jobs change phase, including members without figures. Figures can include provider-reported generation progress or measured Save bytes where available. Keep history out of the poll. The response carries no prompt, filename, media URL, key, upload ID or provider text.

An explicit Seedream multi-request dispatch remains one separately labelled group at its existing Jobs anchor `/jobs#job-<batch ID>`. Overview filters use its member states and the strip counts it once. It uses no D2 detail route or D2 copy reservation. Test a mixed overview containing a Seedream dispatch, a D2 batch and a standalone job.

**Studio activity strip.** It sits in `StudioShell` and is visible on every studio page. Show one item per active batch or standalone job, plus this tab's Queue-when-ready intents. Show one shared Upload segment for batches with files, then a marker per visible member filled only by its own provider-reported generation progress or measured Save bytes. Use counts when space is limited and leave unavailable figures empty. Past 20 items, "and N more" links to Jobs. The strip is a region labelled "Activity".

- **Progress bars, 2026-12-23.** The composers, Activity strip and Jobs use labelled, non-interactive `role="progressbar"` tracks styled with Panda. Set the minimum to zero. Leg A reports bytes sent against a positive file size. Activity and Jobs use percentages. Keep the value within the range and match the fill to it. Give uploads the displayed byte figure as `aria-valuetext`. Use a maximum of 100 for percentages and indeterminate bars. Without a positive total on Leg A, show indeterminate progress. Indeterminate bars omit `aria-valuenow` and `aria-valuetext`. In forced colors, outline tracks and stage markers with `CanvasText` and use `Highlight` for fills and completed markers.
- A polite live region announces phase changes once, identifying the batch and the affected member or shared file. It announces neither percentages nor countdowns.
- An indeterminate bar does not animate under `prefers-reduced-motion`.

**Jobs.** The overview reads an indexed cursor page of up to 20 batch or standalone rows, newest first by start time with the group ID breaking ties. Apply the selected filter before paging. Count every matching group and compute each displayed batch's totals across all of its members. Show at most four saved thumbnails per group. Older pages and the batch detail keep the rest reachable. A 2 s refresh reads only the visible page. Test two pages with tied start times and a batch with more than four saved members. Check that the cursor skips or repeats no group, the filter finds matches on either page, totals include every member, and only four thumbnail descriptors are returned for that batch. Show model, job count, input summary, stage and outcome counts, saved thumbnails, start time and cost. All, Active, Needs attention and Saved match any member in the corresponding state. Label totals combining reported amounts and estimates as part estimate, and show a known subtotal when charges are unknown. Count an evidenced shared upload charge once and preserve each provider's billing and wallet rules.

A one-job batch looks like a standalone job and links to `/jobs/<id>`. Multi-job items link to `/jobs/batch/<id>`. Both pages require the owner's bearer. The batch page lists jobs in claim order with per-member outcomes and costs, then both legs of each shared upload, its attempts, copy numbers, jobs using each copy and the reason for replacement. Read member, copy and copy-use lists by indexed cursor in pages of 20, with totals across the full batch. All history stays reachable. The job page links back to the batch and to previous and next members by position. Its Upload section shows the outcome for its assigned copy and links to the shared attempts. Waiting jobs offer **Leave the line** ([§4](#4-waiting-in-line)). Existing Refresh and Retry download act on the original task. [Run again](SPEC-stored-prompts.md#run-again) only prefills a new draft for Review. Jobs keeps its 2 s history reload and reads `/activity` through the shared poller. A persistent polite live region announces changes the strip cannot describe, such as a download expiring or a set still missing images. Unchanged history reads stay silent.

**Design.** Follow the owner-selected D2 mockup in light and dark down to 320 px. Style with Panda tokens. Keep the existing interactive Ark controls. Verify the states on built pages and keep links, filters and progress accessible by keyboard and screen reader.

## 4. Waiting in line

Queue returns a durable job ID at claim. A claim that needs new uploads joins its provider's line. A job that shares an upload already queued or in progress waits on that work. A job with only usable hosted copies needs neither an upload slot nor a buffer.

- **Slots.** Each provider has one upload slot per installation: one file in flight at a time.
  - Poyo.ai: the slot keeps its fixed 10-upload window usable by one sequence.
  - ToAPIs: it documents no upload limit (see [§5](#rate-limits)). Its route can be slow, and parallel uploads would share one uplink, so a second slot would lengthen each upload without finishing sooner.
- **Durable phase.** A job waiting for its own grant or depending on another member’s queued or granted upload has `file_phase` value `waiting` until its model handoff or a grant of its own. Jobs shows "Waiting for the upload slot · 1 upload entry ahead" or that it is waiting for its batch's active upload.
- **Order.** Each provider's line is strict first in, first out by the first claim needing that upload work, then row ID. The head grants in one transaction that checks the runtime owner's nonce. Transfer newly needed distinct files in first-slot order.
- **Buffer.** Slot first, then buffer. Only a head whose provider slot is free and whose submit gate is open joins the shared buffer queue. That queue is first in, first out across providers, in claim-time order. Reserve for the largest buffered file that will actually transfer under that entry, within the shared 32,000,000-byte dispatch quota. A streamed stage contributes zero ([Uploads 2](#8-amendments)). Releasing buffer wakes the waiters. A large waiting entry is never overtaken by a stream of smaller entries from the other provider. ToAPIs can run beside Poyo.ai when the buffer has room.
- **Cooldown.** A head in a [provider submit cooldown](SPEC-live-image-batches.md#when-an-extra-post-is-allowed) waits for it to end before it joins the buffer queue or moves `waiting → claimed`. An upload attempt that meets one waits like a [hold](#delays-and-holds), subject to the receipt-expiry and 90-minute checks. A claimed submission still never waits through a cooldown: the edit boundary keeps its stop.
- **Wallet.** For Poyo.ai, open the initiating job's wallet interval at the upload grant and take its existing starting-balance read. Count the grant as one upload contribution to the initiating job’s interval. In comparisons against other work, count the copy once through settlement even if its initiating job stops before submission. A member that only shares or reuses copies starts its own wallet interval at its model send boundary. Any job dependent on a copy with uncertain attempts withholds its own comparison. Keep the bounded uncertainty window and never sum wallet movements as a batch charge.
- **Custody.** At claim, hash each staged file in bounded chunks without the dispatch buffer. Claimed transfers pin the required stages in the existing scratch pools while they wait and run. At grant, verify each stage again before the first upload. Verify it once more as it enters the buffer or streams. A changed digest stops affected work as `stage-changed` before that file's POST where detected before send. Preserve earlier outcomes and the streamed mismatch rule. The dispatcher keeps the reviewed key in memory while the job waits. Settings' warning about work in progress covers waiting jobs.
- **Live capacity.** At most 20 D2 claims per installation may hold dispatch state. This bounds requests and captured keys even when a share-only waiter pins no stage. After exact replay, check and reserve a place in the same fenced transaction as first claim. Concurrent claims for the last place admit one. When full, return a retryable local busy result before creating a job, changing the open batch or copy plan, or making any provider call. Show “All 20 dispatch places are in use. Nothing sent. Try Queue again when a place opens.” The creator can retry from the same Review while its terms still match. If it already claimed, replay returns the original job even at capacity.
- **Capacity release.** Release a claim's place when its local dispatch ends, including a stop, a failure or a model POST whose acknowledgement remains uncertain. If it still owns a granted copy, release only after that transfer settles and the captured key is discarded. Tracking and Save use no dispatch place. Shutdown and restart settle abandoned work via the existing recovery rules and release every place without resending. Capacity never caps total batch membership or rolls a draft into a new batch.
- **Scratch full.** The message becomes "Local scratch full. Remove a staged file, wait for idle expiry, or leave the line on a waiting job in Jobs."
- **Leave the line.** A waiting job offers **Leave the line**. In the runtime owner's fenced transaction, stop the job as `unsent`/`cancelled` and release its stage references. Once it wins its own grant, Leave answers “The upload already started”. A member that has won no grant and depends on another job's active copy can still leave before its model handoff. Drop its dependency while preserving work any other member needs.
- **Before grant.** A numbered copy pins its stage at reservation. Every pre-grant stop removes that member's authority in the same fenced transaction, including Leave, key change, receipt expiry and copy retirement. If the last authorizer leaves, cancel the copy, remove its line entry, release its stage and stop its share-only waiters unsent with a fresh Review required. Repeat until each remaining queued copy has an authorizer, including when a share-only waiter stops and thereby drops authority for another copy. Record one terminal event per cancelled copy.
- **Grant.** In the fenced grant transaction recheck the current time and expiry or retirement of every assigned receipt, including later positions. Stop ineligible members and apply the cancellation rule before selecting the earliest eligible authorizer. It becomes the initiating job for wallet, diagnostics and first-use-only receipts. The numbered copy keeps its pinned stage and acquires that member's captured key and bounded retry authorization through settlement. Sharing alone gives no authority to send.
- **Key change.** Removing a provider's key, or changing its revision, closes the old batch to new claims and moves its waiting jobs to `unsent` with stop `key-changed`. A job sharing another member’s granted upload is still a waiter and stops on a key change. Jobs already granted their own upload or past their own model handoff keep the operation’s captured-key rule. A new revision cannot reuse the old uploads.
- **Stop and restart.** On shutdown and boot, close open batches and discard their hosted URLs. Model requests still waiting before their submission boundary settle as unsent and interrupted. Their assigned upload copies settle independently under §5. Already acknowledged tasks keep tracking. Preserve each upload's durable outcome, including uncertainty from an in-flight attempt. Boot reclaims scratch. New work requires a fresh draft, Review and consent. No recovery path sends an upload or submission.
- **Concurrent claims.** Fence the replay lookup, batch membership and ordinal, stage references and new copy reservation with the durable claim. Only one contender creates each needed copy. A second accepted member may depend on that work without taking another slot, buffer or position in the upload line. New transfers take their own FIFO position even when the batch has earlier work. A contending claim outside the allowed shared scope still gets the retryable busy answer.

The Poyo.ai upload window becomes a wait as well. The claim no longer refuses when the remaining allowance is short. Each attempt, on either provider, runs in this order:

1. Wait outside `withProviderSendLock` (`submit-gate.ts:12`) for any [hold](#delays-and-holds), any submit cooldown and, on Poyo.ai, room in the local rolling 60-second window.
2. Resolve and pin the destination.
3. Pass `fileSendBoundary`, which rechecks them under the lock. If one has closed, release the lock, wait, then resolve and pin again, so the 30-second connect bound always starts from a fresh pin.

Jobs shows "Waiting for Poyo.ai's upload allowance · about 40 s".

**Shutdown.** Every wait in this spec (line, window, hold and backoff) wakes at once on shutdown and settles without sending. An upload POST in flight is aborted through file-post's `AbortController`, which now follows the shutdown signal, and settles `upload-unknown` after a fixed 5-second drain bound.

## 5. Upload robustness

### Timeouts

One 60-second deadline per upload is replaced by four bounds per attempt.

| Bound | Poyo.ai | ToAPIs | Why |
| --- | --- | --- | --- |
| Resolve and connect: DNS pin, then the first body pull | 30 s | 30 s | Bounds an unreachable host. TCP and TLS finish before the first pull. |
| Stall: no new body pull | 90 s | 120 s | A connection that stops moving is caught by stalling, not by total time. ToAPIs gets more because the owner reports very slow uploads. |
| Receipt: body fully produced to complete response | 120 s + tail | 300 s + tail | The buffered tail still crosses the wire after the last pull: tail = min(size, 8 MiB) ÷ 33 kB/s, about 254 s at most. Then the provider stores the file before answering. Poyo.ai's example 500 reads "Failed to write file to storage", and ToAPIs' sequence diagram saves to storage before returning the URL. Neither states a duration. |
| Attempt ceiling | 5 min + 1 min per 2,000,000 bytes, at most 60 min | same | A floor of about 33 kB/s: a 10 MB file gets 10 min, 30 MB gets 20 min, 100 MB gets 55 min. It caps every other bound. |

The 8 MiB lead is a design assumption about Bun's and the kernel's buffering, not a proven bound. The slow-reader fixture checks it for both providers' receipt bounds.

Neither provider documents a client or server upload timeout, though Poyo.ai lists business code `408` "Request timeout". With this shape, a slow upload that keeps moving runs to its ceiling. The ceiling exists only because an attempt holds its provider's slot and the dispatch buffer, and because a connection can trickle bytes indefinitely. A file starts no new attempt 90 minutes after its first attempt started. The submission keeps its 30 s deadline.

Bun 1.5.0's `fetch` has a per-request socket idle timer, 5 minutes by default (`BUN_CONFIG_HTTP_IDLE_TIMEOUT`), which would fire inside the ToAPIs receipt bound. Each upload sets Bun's `timeout` option to the attempt ceiling plus 60 s, so Siluet's own bounds always fire first and classify the outcome. Bun never retries a POST.

The owner asked whether 120 s and 300 s are enough for slow ToAPIs uploads. They stay, and rise only when a diagnostics record shows a legitimate upload going over.

### Retries

The dispatcher retries an upload only for the outcomes below. Each retry recreates the body from the same verified buffer, or for a streamed stage from the same file, verified again ([amended by Uploads 2](#8-amendments)). An attempt is **not sent** only when the transport proves no request byte left. Anything else after the pin is **uncertain**: the provider may have stored a copy.

Classification runs in this order. The first matching row wins. A stage change Siluet detects itself during an attempt, such as a streamed digest mismatch that errors the body, is row 12 whatever the transport then reports, and the attempt still counts as uncertain if any byte may have left ([amended by Uploads 2](#8-amendments)).

| # | Outcome | Retry? |
| --- | --- | --- |
| 1 | Transport-policy violation: redirect, unsafe destination, oversized response; a contradictory receipt; a transient status alongside contradictory `data` | No. |
| 2 | DNS lookup failure, before the pin | Yes, not sent. It does not count against the Poyo.ai window. |
| 3 | Connect or TLS failure before the first pull | Yes. Not sent only once the slice-3 loopback TLS test proves on the pinned Bun that the failure precedes any request byte; until then uncertain. |
| 4 | Stall, receipt or ceiling timeout; a reset before the whole body was produced; a success before the whole body was produced | Yes, uncertain. |
| 5 | Lost acknowledgement: after the whole body was produced, the connection ends without a complete response, or a `2xx` response has no readable JSON object | Yes, uncertain. |
| 6 | ToAPIs `read_request_body_failed` (HTTP 400), checked before row 10 | Yes, uncertain. |
| 7 | HTTP or Poyo.ai business `408`, `429`, `500`, `502`, `503` or `504`; ToAPIs `rate_limit_exceeded` or `rate_limit_unavailable` | Yes, uncertain. |
| 8 | Poyo.ai HTTP `520`–`524` from Cloudflare | Yes, uncertain. |
| 9 | Poyo.ai HTTP `402` without the documented business-code envelope | No. The copy settles `unknown`. |
| 10 | Documented rejection: validation `400`, `413` or `422`; authorization `401` or `403`; Poyo.ai business `402`; ToAPIs quota codes | No. The copy settles `rejected`. |
| 11 | Confirmed storage with an unusable, expired or colliding URL, or a mismatched MIME or size | No. |
| 12 | Unknown `404`, any other status, a changed stage or shutdown | No. |

An error status whose body holds `data`, a file ID or a URL is row 1. Otherwise an HTTP status in rows 7 and 8 is retried whatever its body, including Cloudflare's HTML 502 and 520–524 pages and Poyo.ai's documented `detail`-only 429 and 500. Every other code, a body code or a row-10 status, counts only inside its provider's error envelope, which never holds `data`, a file ID or a URL. Anything else is row 1.

- **Poyo.ai.** `success: false` with a numeric `code` equal to the HTTP status, or with any code on a `2xx`; or, with no `code`, FastAPI's `detail`, a non-blank string or a list of `{loc, msg}` entries, on HTTP `400`, `401`, `403`, `413` or `422`.
- **ToAPIs.** `success` absent or `false`. The code is the nested `error.code`, else a top-level `code` or string `error`; `read_request_body_failed` may also arrive as `error.type` or `message`. The nested `error` form without `success` is valid, and is how the rate-limit codes arrive (`providers/toapis/upload.ts:24-27`, `rate-limits.ts:3-13`).

Poyo.ai is behind Cloudflare: `api.poyo.ai` resolves to Cloudflare addresses and answers with `server: cloudflare` and `cf-ray`. Cloudflare's proxy timeout for Poyo.ai is unknown, so a long receipt can end as a `524`.

**One terminal rule.** When retries stop, live or in recovery, a numbered copy without a valid receipt, confirmed storage or documented rejection settles `unknown` if its uncertain count is above zero, otherwise `unsent`. A later proven-unsent attempt never clears earlier uncertainty. Confirmed storage with unusable data (row 11) settles `unusable`. A copy that settles `stored`, `unusable` or `rejected` after uncertain attempts keeps that count for Jobs and wallet comparisons. A terminal upload failure stops every unsent job that needs the copy. Jobs with a model POST already handed off, and jobs using other copies, keep their paths.

### Delays and holds

- **Delay.** Before retry n, wait max(backoff, a valid `Retry-After`, any active provider hold, the Poyo.ai window wait). Backoff is min(60 s, 2 s × 2^(n−1)) × a uniform factor in [0.5, 1]: about 1–2, 2–4, 4–8, 8–16 and 16–32 s. Both providers advise it: Poyo.ai's "Implement exponential backoff retry logic for handling rate limit errors", and ToAPIs' "exponential backoff with jitter and bounded retries".
- **`Retry-After`.** Delta-seconds or an HTTP-date, at most 64 characters. An invalid, past or zero value counts as absent. A Poyo.ai `429` sets a hold of max(60 s, a valid `Retry-After`), so a shorter `Retry-After` is raised to 60 s.
- **`X-RateLimit-*`.** ToAPIs lists `Reset` without units. As in `queryLimit`, only a depleted bucket (`Remaining` is `0`) with a ten-digit `Reset`, read as Unix seconds, sets a hold, capped at 10 minutes from now. Any other reset value is left uninterpreted.
- **Holds.** A `Retry-After`, a rate-limit reset or a Poyo.ai `429` sets a durable provider hold, even on a file's final attempt. It is stored in a new `upload_after` column of `provider_gate`, which only uploads read; uploads never write `submit_after`. A new hold merges by taking the later deadline, and a `Retry-After` hold is capped at 1 hour from now. Holds carry across jobs and restarts. A `Retry-After` over 10 minutes stops the copy as throttled. The hold still applies to later uploads.
- **Not-sent failures.** Rows 2 and 3, once proven not sent, cost nothing at the provider. They do not use one of the 5 retries until 10 minutes after the file's first attempt started; after that, each counts as an ordinary retry, and the 90-minute cap stays the file's deadline. The file's first attempt is never a retry, sent or not, and the file stops once it has used its 5 retries. A row-3 failure comes after the send boundary (see [count and recovery](#count-and-recovery)), so a fenced correction decrements `attempts` and returns the Poyo.ai window start in the same transaction that records the outcome. Its event, `upload.attempt.failed` when another try follows or `upload.failed` when it is terminal, carries `sent: false` and `attempt: null`, and never counts toward "n of 6". Crash recovery never corrects: an attempt left `uploading` stays counted and uncertain.
- **Before every sleep and every attempt,** recheck the file’s 90-minute cap and every already-stored receipt in every dependent job, including later slot positions. Apply each job’s first-use or shared-use deadline. Stop only the jobs whose receipts expire before the next attempt. After grant, retry the same numbered transfer within its authorized attempt and time caps while a viable assigned member still needs it, even if only a share-only waiter remains. The transfer uses the captured key; changing keys never grants another transfer. At each model handoff recheck every assigned receipt, including its retirement status, the filled body and the submit gate. Serialize retirement from a verified attributable failure with the final model send boundary. If retirement wins, stop affected unsent jobs and require a fresh Review for replacement. If the handoff wins, continue tracking that submission. If a copy fails or expires after claim, stop unsent jobs that need it with the reason. If its receipt permits first use only, stop the other waiters before model submission and identify why they need a separately reviewed upload. Already submitted jobs and members with usable assigned copies keep their paths. Release unused work. A separately reviewed Generate can authorize a replacement, and an accepted waiter never silently changes copies.

### Count and recovery

- **Durable count.** Each attempt passes the existing send boundary: the durable marker, the Poyo.ai window start, the cooldown check and handoff. Count up to six sent attempts per numbered copy, shared across every dependent job, with the existing 90-minute cap. Record `attempts`, `uncertain` and the durable `retrying` or `uploading` phase once per copy.
- **Restart.** A slot left `uploading` counts its interrupted attempt as uncertain and settles `unknown`, from its durable marker. A slot left `retrying` follows the [one terminal rule](#retries).
- **Job phase.** For interrupted upload work, derive the phase from assigned copies: `upload-unknown` if any is `unknown`; else `stored` with stop `interrupted` if any was stored; else `unsent`. Apply that file phase to every still-pending job assigned the copy, including a waiter. Preserve an already-terminal member’s recorded outcome. If job B joined job A’s in-flight upload and both stop before a receipt, Jobs shows B’s model request as unsent/interrupted and its shared upload as outcome unknown. Keep the uncertain attempt and billing window once on the copy, and reference it from both jobs. Keep receipt outcomes in history. If the job crossed the model send boundary without a durable acknowledgement or rejection, show **May have been submitted**. Recovery never resumes a retry and never sends.
- **Jobs.** For example: "Uploaded on attempt 3 · 2 earlier attempts may have left copies on ToAPIs".

### Rate limits

| Provider | Documented | Siluet |
| --- | --- | --- |
| Poyo.ai | 10 uploads per 60-second fixed window per user, per upload endpoint, shared by API keys and web sessions. 429 on excess. | A local rolling window, the stricter reading, counts every sent attempt and waits for room (see [§4](#4-waiting-in-line)). Activity outside Siluet can still use up the window, so a 429 is retried after at least 60 s. |
| ToAPIs | Account-wide token buckets for async submit (300 RPM, burst 50), async query and synchronous requests. Uploads are not named in any bucket. Model services may also throttle. | One upload in flight. Honour `Retry-After` and the `X-RateLimit-*` headers as above. `providers/toapis/rate-limits.ts` gains `uploadThrottled(status, category, body)` beside `submitThrottled`, and it accepts any category because the upload's category is undocumented. |

### What a retry means

Retrying an uncertain upload is safe for generation spending. It can still leave a duplicate copy, and on ToAPIs it can add an unknown upload charge.

- **No generation.** On both providers an upload creates only a hosted file. The submission is a separate POST that Siluet sends once.
- **Duplicate hosted file.** An uncertain attempt may have stored a copy that Siluet never learns of.
  - Poyo.ai deletes uploads automatically 72 hours after upload.
  - ToAPIs registers uploads as account files (`source: upload`), kept under the account's retention: 30 days by default, and an account may shorten it. Deleting them needs the System Access Token, which can also write keys, so Siluet does not.
  - Jobs and Review say how long a duplicate copy may remain.
- **Billing.** The [2026-12-09 check](decisions.md#upload-pricing-check) observed no charge for four small uploads on either provider; Poyo.ai shows only whole credits.
  - Poyo.ai documents no upload price and no zero price. Its upload routes list business `402` "Insufficient credits", and [attachment pricing](SPEC-poyo-attachment-pricing.md) treats uploads as transfers on the owner's observation. The owner extended that decision to retried uploads, including retries after an uncertain attempt, with no extra consent ([D1](decisions.md#uploads-in-the-background)).
  - ToAPIs documents no upload price, and its upload cost stays unknown under the existing consent.
- **Storage quota.** Neither provider documents one. That stays unknown. A quota refusal is a documented rejection and is never retried.
- **Rate allowance.** Every sent Poyo.ai attempt uses one start in the 10-per-minute window. ToAPIs' accounting for uploads is unknown.
- **Wallet.** Wallet comparisons are informational. Poyo.ai's own balance is authoritative for remaining credits. A Poyo.ai upload that stays uncertain (`uncertain` > 0 on any slot, or an `upload-unknown` job whose model request was never sent) withholds comparisons for a bounded window:
  - the numbered upload copy stores `uncertain_from`, the start of its first uncertain attempt, and `uncertain_until`, the end of its last uncertain attempt plus 10 minutes. For an attempt settled by recovery, the recovery time stands in for its end;
  - each dependent job withholds its comparison and closes its own wallet interval without an after-read. Closing a job leaves the copy’s active or uncertain interval available for overlap checks;
  - `markWalletOverlap` (`image-batch-store.ts:45-51`) checks other open job intervals and active or uncertain upload copies across key revisions. Exclude the comparing job’s own granted copy from self-overlap; its own uncertainty independently withholds comparison. An uncertain upload suppresses overlapping comparisons only from `uncertain_from` to `uncertain_until`;
  - the new columns arrive with a fresh schema, since a development installation is refused rather than migrated ([D3 delivery](decisions.md#delivery-and-migrations)), so no legacy `upload-unknown` job needs a backfill.

  An uncertain submission, `edit-unknown` or any non-file Poyo.ai job in state `unknown`, keeps today's rule and withholds later comparisons indefinitely. That clause of `markWalletOverlap` excludes `file_phase='upload-unknown'`.

Review signs the upload plan and the statement that each authorized copy can take up to 5 retries. A retry or a later replacement can leave an extra copy on the provider, kept up to 72 hours on Poyo.ai or 30 days by default on ToAPIs. ToAPIs upload cost remains unknown. Review says that Siluet waits and retries a Poyo.ai upload throttle and stops before the model request if the upload still fails. Each job authorizes at most one model POST. The disclosure change makes unused earlier file Reviews stale.

### Submission rule

Each D2 draft-batch job reserves and sends its own generation, edit or video request at most once, using the existing provider-wide send-start serialization. A rejection or uncertainty never triggers another submission. Siblings settle independently, subject to their shared dependencies and the same submit gate. Each model handoff stops if the gate is closed. [D4](decisions.md#d4--optional-filtering-on-media-requests) · [Poyo.ai limits](https://docs.poyo.ai/index.md)

## 6. Failure records

The dispatcher records upload events in the [diagnostics](SPEC-diagnostics.md) store. That spec owns the event names, envelope, detail-key registry, storage, retention, log view and support report. This spec owns when each event fires:

| Event | Fires when |
| --- | --- |
| `upload.started` | a file's first attempt starts |
| `upload.waiting` | work enters the upload line, or waits for the Poyo.ai window or a hold |
| `upload.attempt.failed` | an attempt fails and another is scheduled |
| `upload.succeeded` | the final attempt returns a valid receipt |
| `upload.failed` | the file's upload ends without a usable receipt, a receipt expires before submission, or the queued copy is cancelled before grant |

Record one event per shared upload transition using the reserving job for a line event and the initiating job selected at grant for its attempts and terminal outcome. On cancellation before grant, the reserving job records one terminal `upload.failed` with its assigned position and copy, `outcome: unsent`, `reason: cancelled`, `sent: false`, `attempt: null`, `http: null` and zero retries used. Resolve each event’s local job, position and copy number through the stored batch assignment to the same distinct file and numbered copy, including when the reserving and initiating jobs differ. A waiter losing reuse eligibility after successful upload records its own stop without emitting another upload failure. Shared history connects the other members to that copy. What each event carries:

- **Envelope.** The job, attempt n of 6, the HTTP endpoint, status and duration, and the provider's request ID as `ids.providerRequest`. The upload transport keeps `x-request-id`, `x-trace-id` and `cf-ray` beside `retry-after` and the `x-ratelimit-*` headers, which are all it keeps today (`file-post.ts:104-113`). It keeps these metadata headers as soon as the response headers arrive, whatever the upload's outcome. Today a body that fails after a status other than 429 or 503 drops them (`file-post.ts:115,145-151`); that changes so the failure still reports them. Diagnostics takes the first that passes its [provider ID checks](SPEC-diagnostics.md#event-envelope) and labels it by header name; with none, the report reads `not reported`. ToAPIs documents `X-Request-Id` only on its Access API, but every ToAPIs upload in the [2026-12-09 check](decisions.md#upload-pricing-check) returned one; Poyo.ai uploads returned only `cf-ray`.
- **Detail keys.** `position`, local `copy` number, `files`, `mime`, `bytes`, `bytesRead`, `phase`, `outcome` and `reason` (`dns`, `connect`, `stall`, `receipt`, `ceiling`, `reset`, `http-5xx`, `cloudflare`, `throttled`, `body-read`, `validation`, `shutdown`, `interrupted`, …). Also `retryInMs`, `retryAfterMs` and `timeoutMs`, `retriesUsed` on the `upload.succeeded` or `upload.failed` that ends a file's retry loop (the retries the file used under the [§5](#delays-and-holds) count that also stops it, not-sent failures past 10 minutes included; the later `upload.failed` of an expired receipt has none), plus the timings `resolveMs`, `firstPullMs`, `sendMs` and `receiptMs`, the wait kind `wait` and the boolean `sent`. The timings, `copy`, `wait`, `sent` and `retriesUsed` are keys this spec asks the diagnostics registry to add.
- **Provider text.** The excerpt, `providerCode` and the error type follow the diagnostics redaction pipeline and its upload allowlists, including the code charset and the 64 KiB read. This spec defines no excerpt of its own. A provider may echo a signed upload link, so an upload response whose 64 KiB read holds a link (a `://`, a `//` before a host, a dotted host before `/` or `?`, a query string such as `?sig=` or `&sig=`, or a path before `?`) or an escape sequence that could hide one (`&#`, a named HTML entity, `%` and two hex digits, or a backslash `\u`, `\x` or `\/`), or that was not read whole, has all provider-derived fields and header request IDs withheld: no text, code, error type, `detail` item, content type, length or `ids.providerRequest`. Nothing is decoded. So does every later event for the same file, even when its own response is clean or it has none, such as a hold or an expiry. Only the status, outcome, timings and attempt and position facts stay, and `providerTextWithheld` is set. Except for local GIF uploads, a clean response keeps a header request ID that passes the provider ID checks and holds no known value, the attempt's own receipt URL included. A raw `Retry-After` is recorded only as the parsed `retryAfterMs`.
- **Local GIF uploads (`image/gif`).** A provider response can echo an original GIF comment or palette entries present in either mode. The upload dispatcher supplies only a withholding flag in place of the raw response body and headers. Diagnostics stores no excerpt, provider code, header or body request ID, or receipt URL. A validated URL may still be used in memory to redact other events. From the first response onward, every upload event for this file sets `providerTextWithheld`, including retries and later events without a response. For a report anchored on one of those events, the [support report](SPEC-diagnostics.md#provider-support-report) shows “Provider text withheld.” and lists the provider request ID as `not reported`. Events recorded before the first response have no GIF withholding flag. The transport still uses applicable rate-limit headers. Typed upload facts remain available, including HTTP status, parsed `retryAfterMs`, scheduled `retryInMs`, timings, position, attempt, MIME, byte counts and Siluet’s classified reason.

These fields match ToAPIs' support request: request time and time zone, model, endpoint, HTTP status, request ID, code or reason, and file format and size, without keys, signed URLs, prompts or media.

Diagnostics amends the "discard provider text" rule for its events only. Jobs and durable records still discard detail strings and raw responses ([local-file edit](SPEC-seedream-file-edit.md) :26, :30; [catalog engine](SPEC-catalog-engine.md) :281, :579).

Slice 3 ships after the diagnostics store's first slice. If it ships first, events go to a sink only tests read, nothing is written to the console, and failed attempts before diagnostics lands leave no record.

## 7. Credentials, media access, retention and redaction

- **Credentials.** The dispatcher holds the reviewed key in memory from claim to the job’s last POST and through settlement of its granted transfers, including time in the line, a hold and backoff, and uses it for every attempt. The key never enters the progress map, `/activity`, events, Jobs or the browser. Leg A authenticates with the browser-key bearer through the shared core.
- **Media access.** Staged copies stay bound to owner, session and draft. A numbered transfer pins its verified stage, independent of the member’s lease, until that numbered transfer settles or is cancelled before grant ([amended by Uploads 2](#8-amendments)). `/activity` and events carry no media, original names, prompts, hosted URLs or upload IDs. The progress map holds only numbers and phases.
- **Retention in Siluet.** Keep open-draft bindings, hosted URLs and live progress in server memory only. Persist opaque batch IDs, membership and positions, slot-to-copy mappings, start times, deadlines and bounded phase, retry and outcome facts for history and recovery. Keep provider holds durable. Intents live only in tab memory. Prompt display and retention follow [Stored prompts](SPEC-stored-prompts.md).
- **Retention at the provider.**
  - Poyo.ai uploads are deleted 72 hours after upload.
  - ToAPIs keeps uploads for its account retention, 30 days by default, shortenable.
  - Each uncertain attempt may add one copy, and Jobs says so.
- **Redaction.** Apply the [§6 failure-record rules](#6-failure-records), including unconditional response withholding for local GIF uploads. The existing rule stands: no media, original names, paths, raw responses, upload IDs or reusable links in records, logs, errors or persistent browser storage.

## 8. Amendments

This spec amends each rule below. The D2 table uses the pre-D2 baseline `ee48fd9`. The earlier table retains the catalog-engine line references from its original publication in `9cbdd18`. Each amended file links here. The rows marked **Uploads 2, 2026-12-09** are amendments to this spec by [Uploads 2](SPEC-uploads-2.md#c-staging-memory-and-disk), for its streamed audio and video stages only.

The following D2 changes apply to independently reviewed batch members. Each operation keeps its exact validation, consent, receipt checks, send limits and Save behavior.

| Spec and baseline lines | D2 change |
| --- | --- |
| [Single-file edit](SPEC-seedream-file-edit.md) 24–26, 30, 36, 38–39 | Review and dispatch use the assigned numbered copy. The initiating upload pins the stage, and a fresh Generate can reuse an eligible receipt with valid stages and fresh consent. Apply per-copy terminal outcomes and the [batch acceptance checks](#9-acceptance-and-slices). |
| [Ordered file edit](SPEC-seedream-ordered-file-edit.md) 11, 15, 23–31, 35–38 | Preserve distinct file and URL positions, then transfer only newly authorized copies in slot order and fill all slots from their assignments. Use the batch Review plan, transfer custody, shared history and copy-scoped wallet rule. |
| [Catalog engine](SPEC-catalog-engine.md) 278–282, 299–313, 329–333, 707–717 | Derived edits, G8c, G8d, Bria and ToAPIs Mini use the numbered-copy plan, copy custody and receipt assignment. This replaces the per-job upload counts and custody in those release checks. Keep a reusable receipt URL in batch memory through its allowed use, including Mini's dispatch-only URL clause at line 713, and discard it under [§2](#open-batches-and-hosted-copies). |
| [Uploads 2](SPEC-uploads-2.md) 148, 179, 184–203, 223, 235 | Assign and retain streamed copies under the same batch rules. Review, reuse and replacement checks apply to qualified local audio and video. |
| [Attachment pricing](SPEC-poyo-attachment-pricing.md) 13, 17, 21, 23, 27–30 | Review signs the copy plan and distinguishes new transfers from shared or stored copies. Jobs keeps the copy-scoped wallet and replay rules. |

| Spec and line | Rule | Becomes |
| --- | --- | --- |
| [Local-file edit](SPEC-seedream-file-edit.md) :7 | Zero automatic upload or edit retries | Uploads retry under [§5](#retries). The edit stays at zero. |
| Local-file edit :23 | The creator previews the verified staged bytes in Review | Queue when ready accepts a pending slot without a preview ([§2](#2-queue-when-ready)). |
| Local-file edit :24 | Review binds the exact staged bytes and the "sole attempt"; "Upload busy · nothing sent" over the buffer quota | Queue when ready binds the [acceptance terms](#acceptance-terms) and the slot mapping. One submission and up to 6 sent attempts per file. The claim waits in line for the buffer ([§4](#4-waiting-in-line)). |
| Local-file edit :25 | A 60-second upload deadline | [§5 timeouts](#timeouts) |
| Local-file edit :26 | Recovery phases | `waiting` recovers to `unsent`/`interrupted`, and `retrying` as in [§5](#count-and-recovery). Recovery still sends nothing. |
| Local-file edit :30 | Transport, timeout, 429 and 5xx stop the upload | Classified and retried under [§5](#retries). |
| Local-file edit :38 | No extra POST after any failure | Up to 5 upload retries; still no extra edit POST. |
| [Ordered file edit](SPEC-seedream-ordered-file-edit.md) :21 | Refuse before claim for a competing draft or short Poyo.ai allowance; Review says a throttled upload stops the rest | Join the line. Wait for the window. Retry a 429, and Review says so. |
| Ordered file edit :23–:24 | Refuse an active cooldown before claim; retryable busy result on insufficient capacity; a cooldown at an upload send boundary leaves the remaining uploads and the edit unsent | The cooldown still refuses at Queue; a head waits one out in the line, and an upload attempt that meets one waits like a [hold](#delays-and-holds). The edit boundary keeps its stop (:25). After admission, a busy upload slot means waiting in line. The 20-place dispatch limit and contention outside the permitted batch and copy can still refuse a first claim. A second fresh Review in the same scope may share the same reserved stage and copy. |
| Ordered file edit :23–:24 | Verify at claim using the reservation; the first file uploads from the claim snapshot | Hash at claim without the buffer; verify every file at grant and again as it enters the buffer ([§4](#4-waiting-in-line)). |
| Ordered file edit :25 | At most one POST per file; the 60-second deadline | Up to 6 sent attempts per file and one submission; [§5 timeouts](#timeouts) |
| Ordered file edit :36–:37 (release checks) | A cooldown during the starting balance read or after an upload's send-start leaves later uploads unsent; a busy buffer or short Poyo.ai window refuses before claim; a 429 on a middle slot stops the rest | Those uploads wait out the cooldown, the line or the window, and a 429 is retried, as tested in [§9](#9-acceptance-and-slices). A gate still closed at the edit boundary stops the edit unsent with earlier receipts kept. |
| [Catalog engine](SPEC-catalog-engine.md) :261–:268 (G8c) | Frame review, uploads and the shared throttle disclosure | G8c frames take Review when ready; the throttle sentence and retry statement change as in [§5](#what-a-retry-means). |
| Catalog engine :276 | Each file must finish preparation before a draft can Queue | Queue when ready ([§2](#2-queue-when-ready)). |
| Catalog engine :279–:280 (G8d) | Every new Review starts with the charge-risk control unchecked; at most nine uploads; buffer reserved and window checked at claim; a refused window check stops the job | A matching final Review may carry the flags accepted on its provisional Review. At most nine distinct files, each with up to 6 sent attempts. The buffer and slot are granted from the line; the window is a wait. The once-only submission and replay rules stand. |
| Catalog engine :281 | A lost receipt stops dispatch | A lost receipt is an uncertain attempt and is retried. |
| Catalog engine :288 (G8d case 3) | Lose the next receipt; after restart and key replacement the wallet comparison stays withheld | The lost receipt is retried until the eligible attempts run out. The job's own comparison is withheld, a later job is withheld inside the bounded window and compares outside it, and an uncertain generation submission still withholds indefinitely. |
| Catalog engine :289 (G8d case 4) | Two prior starts plus nine refuses; the second nine-file claim is refused as busy; an upload 429 stops further sends | The claim waits for the window. The second claim waits in line and then runs. A 429 is retried. |
| Catalog engine :312 | Bria dispatches one upload POST | Up to 6 sent attempts, one submission. |
| Catalog engine :573, :575 (G11b Mini) | Review names one image upload; consent binds the stage's exact bytes and deadline to one attempt | A pending local starting frame offers Review when ready ([§2](#2-queue-when-ready)). The final Review needs a click and still binds the exact bytes, now to one image file with up to 6 sent attempts and one generation. The buffer is granted from the line. |
| Catalog engine :577 | ToAPIs bytes sent once; 60 s; test busy refusal before claim | Retried under §5; §5 timeouts; test waiting in line. |
| Catalog engine :579 | ToAPIs Mini stops on uncertain transport, timeout, throttling or 5xx | Retried under §5. |
| Catalog engine :581 | No restart, replay or retry issues either POST again | A retry may repeat the upload under §5. The generation POST is still never repeated. |
| [Attachment pricing](SPEC-poyo-attachment-pricing.md) :17, :23 | Queue authorizes "the reviewed transfer"; busy rules unchanged | The transfer may take up to 6 sent attempts per file. An admitted claim waits in line for upload capacity. |
| Derived-file and G8c consent text (`file-edit.ts:172`) | A throttled upload stops the remaining uploads and the model request | Siluet waits and tries again ([§5](#what-a-retry-means)). |
| Local-file edit :32, ordered file edit :31, attachment pricing :21, and `markWalletOverlap` (`image-batch-store.ts:45-51`) | An unresolved upload keeps its wallet interval open and suppresses later comparisons indefinitely | An uncertain Poyo.ai upload withholds its own comparison and those of jobs whose interval overlaps its uncertain window ([§5](#what-a-retry-means)). An uncertain submission keeps the indefinite rule. |
| **Uploads 2, 2026-12-09.** §4 order and buffer | The head needs the shared 32,000,000-byte dispatch buffer, sized for its largest file | A streamed audio or video stage contributes 0 bytes to its head's buffer reservation. A head with a buffered file still joins the buffer queue, sized for its largest buffered file; only a head whose files are all streamed is granted on its provider slot and submit gate alone. |
| **Uploads 2, 2026-12-09.** §4 custody and §7 media access | Claimed stages wait in the 128 MiB pool, exempt from idle expiry until read for upload; each file is verified at grant and again as it enters the buffer | A streamed stage waits in the audio and video pool, exempt from idle expiry across every attempt until the numbered transfer settles or is cancelled before grant, including when its initiating job stops while another member still depends on it. It is verified by file identity and SHA-256 at grant, and on each attempt by identity before the first pull and by hashing while it streams. A mismatch settles `stage-changed` before submission. |
| **Uploads 2, 2026-12-09.** §5 (retries) | Each retry recreates the body from the same verified buffer | A streamed stage's retry reopens and streams the same file under the checks above. |
| **Uploads 2, 2026-12-09.** §5 (classification order) | The first matching row wins | A stage change Siluet detects during an attempt is row 12 whatever the transport reports, and the attempt still counts as uncertain if any byte may have left. |

## 9. Acceptance and slices

Each slice ships on its own, with fixture providers only and no live upload. A Bun loopback server that reads slowly, stalls or answers late stands in for the provider.

1. **Leg B progress and `/activity`.**
   - `onSent` counts file bytes only, ending exactly at the file size, and the prefix is produced in `pull()`.
   - The bar goes indeterminate once the body is produced.
   - `/activity` answers `private, no-store` with only the listed fields. Planted prompt, filename, URL, key and upload-ID markers never appear in it.
   - A poll leaves `last_activity` and the database unchanged, and an idle session still expires. An unauthenticated poll gets 401 and no data.
   - One poller per tab serves the strip and Jobs.
2. **Activity strip.**
   - Visible on every studio page.
   - Polls at 1 s, 15 s and not at all when hidden.
   - Announces phase changes once, including terminal ones from `recent`, and no percentages.
   - Keyboard reaches every link. On built pages check progress names, ranges, byte text, fill widths and the transition to indeterminate with and without reduced motion.
   - Verify the selected D2 layout, mixed-state filters and navigation in light and dark at desktop and 320 px.
3. **Robustness.** Ships after the diagnostics store, or notes the gap ([§6](#6-failure-records)).
   - Each row of the retry table, in order, behaves as listed, with the stated delay or stop.
   - `Retry-After` in both forms is honoured, invalid values count as absent, and one over 10 minutes stops the copy and its unsent dependents. Later uploads wait for the hold.
   - A Poyo.ai 429, including on a file's final attempt, sets an `upload_after` hold of max(60 s, a valid `Retry-After`): none or 10 s holds 60 s, and 90 s holds 90 s. The next job after a restart waits for it, holds merge to the later deadline, a `Retry-After` hold is capped at 1 hour, and `submit_after` is untouched.
   - Envelope fixtures for each provider, including ToAPIs' nested `error` without `success`, route to their rows. Cloudflare HTML 502 and 524 pages and Poyo.ai's documented `detail`-only 429 and 500 bodies retry, and the same statuses with `data` stop as row 1. A lost acknowledgement is retried as uncertain; a contradictory receipt stops, and confirmed storage with unusable data settles `unusable`, keeps an earlier uncertain count and makes no model POST.
   - Stall, receipt and ceiling fire independently. The slow-reader fixture qualifies both providers' receipt bounds, fixed plus tail within the ceiling, and checks the 8 MiB lead. Bun's idle timer never fires first.
   - A loopback TLS test establishes whether a connect failure after the pin is provably unsent on the pinned Bun. If it is, that failure decrements `attempts` and returns the Poyo.ai window start in the transaction that records it, its `upload.attempt.failed` or terminal `upload.failed` carries `sent: false` and `attempt: null` outside "n of 6", and a crash before that transaction leaves the attempt counted and uncertain.
   - The Poyo.ai window counts every sent attempt and waits outside the send lock. A DNS failure does not count. A wait of more than 30 s before the boundary still succeeds on a fresh pin, and an upload that meets a submit cooldown waits instead of stopping. A gate still closed at the edit boundary stops the edit.
   - Expired receipts stop jobs that need them before a sleep. The 90-minute cap stops the affected transfer and its unsent dependents.
   - The submission POST count stays one.
   - A crash during an active retry gives `upload-unknown`. A restart in backoff gives `upload-unknown` after an uncertain attempt and `unsent` otherwise. An uncertain attempt followed by a proven-unsent one still ends `unknown`, live and in recovery. An earlier stored slot gives `stored`/`interrupted`. Recovery makes zero POSTs.
   - An uncertain attempt followed by success stores the slot, keeps `uncertain` = 1 and withholds the job's own wallet comparison. A later job whose interval overlaps the uncertain window is withheld; one that starts after `uncertain_until` compares. An uncertain submission still withholds indefinitely.
   - Shutdown during an attempt aborts the POST and settles `upload-unknown` within the drain bound.
   - Every event fires as in §6 and passes the diagnostics planted-marker checks. A ToAPIs `x-request-id`, a Poyo.ai `cf-ray` and a response with neither reach `ids.providerRequest` as diagnostics specifies. A valid `x-request-id` followed by an interrupted body still reaches it.
   - Review shows the retry statement and the new throttle sentence, and a pre-change unused Review is `stale`.
4. **Waiting in line.**
   - Two Poyo.ai jobs and one ToAPIs job queued together all return job IDs.
   - A Poyo.ai job needing a different upload entry shows "Waiting for the upload slot · 1 upload entry ahead" and then runs.
   - The ToAPIs job runs in parallel unless the buffer is taken. A large waiting job is not overtaken by a steady stream of smaller jobs from the other provider.
   - A changed file at grant stops as `stage-changed` with zero POSTs. A second file changed after the first uploaded stops as `stage-changed` before its POST, and the first keeps its receipt.
   - A Poyo.ai head waits for its slot before joining the buffer queue.
   - Leave the line ends a waiting job `unsent`/`cancelled` with zero POSTs. Racing the grant answers "The upload already started".
   - A key change ends that provider's waiting jobs `unsent`/`key-changed`.
   - With Poyo.ai in a submit cooldown, a ToAPIs head claimed after the Poyo.ai head takes the buffer and runs, and the Poyo.ai head joins in claim-time order once the cooldown ends.
   - Shutdown and boot leave waiting model requests unsent/interrupted with zero new POSTs. Test a waiter on an in-flight shared copy as well as a job waiting before any transfer. Preserve the shared copy’s unknown outcome in both jobs and count it once. Every wait wakes at once.
   - Exact replay returns the original job, and a stage contended outside the permitted batch and numbered copy still gets busy.
5. **Leg A progress.**
   - XHR through the shared core. Existing wrapper tests run against both senders: bearer, one `invalid_token` resend, successor swap, abort on remount, session pinning, `client.leaving`, `recoveryRequired` across remount, `client.recovered()`, and `AbortError`/`TypeError` parity, including a signal aborted before the send or the resend.
   - A throttled loopback body at the route's size limit shows rising figures.
   - Phases appear in order, and the indeterminate state respects reduced motion.
   - In both Studios, hold a busy reply behind a serialized setting read on the first attempt and on a retry. Each wait keeps the neutral label, and the bar disappears between retries.
6. **Queue when ready.**
   - Clicking Queue while an ordinary file is still sending claims the job once, after the final Review validates.
   - A matching final Review queues with no click. Every term category in §2 has one mismatch case that returns `changed`, shows the final Review and sends zero bytes.
   - A final-Review refusal cancels the intent, shows the refusal and sends zero bytes.
   - A file-dependent term, a G8c frame and a G11b Mini local frame each offer Review when ready, and the final Review needs a click.
   - A draft with both ready and pending slots queues once its pending files are ready, after the final Review renews the ready slots' leases.
   - Replacing a file in the same composer draft, a replacement staged with the previous generation, a stage in a retired staging draft, swapped positions and an expired provisional token are each refused or cancelled. An earlier file retried after a later one has staged takes a new staging draft and stages, cancelling any intent bound to the old one; a `busy` or `invalid_token` resend keeps its generation. A Retry after expiry or restart still returns the original job.
   - A pending file that duplicates another slot's file: where the distinct-upload count affects a signed upload count or price, it offers Review when ready, the tab opens the final Review and sends no Queue POST until the creator clicks, and a separate Queue-endpoint test with a provisional and a final token whose counts differ returns `changed`; where both slots authorize first transfer of copy 1 and no signed term changes, assert equal acceptance digests, one upload and both filled slots. A replacement for a first-use-only receipt instead requires a fresh click, with zero traffic from the stale claim.
   - A rotated JPEG cleaned with re-encoding matches the provisional terms. With cleaning off, a rotated original whose Review lacked the rotation note returns `changed`.
   - Each cancellation trigger clears the intent.
   - A direct Queue with a forged or foreign provisional token is refused.

**Dependencies.** Schema v7 keeps the per-job upload retry fields and the [prompt storage setting](SPEC-stored-prompts.md#store), and adds the dispatch Activity indexes. The D2 part of slice 4 first replaces the job-keyed progress map from slice 1 and the per-job attempt counters from slice 3 with copy-keyed progress, attempt counts and wallet uncertainty. Link each member’s slots to their numbered copies under the next fresh D3 schema. The strip can ship against existing job activity first. Before allowing shared claims, verify that two jobs see the same copy’s attempts and one terminal `retriesUsed`, with one contribution from the transfer to the initiator’s wallet interval and a separate interval for each model-only handoff. Verify that the initiator’s own copy alone never suppresses its comparison and that overlapping independent work does.

**D2 batch acceptance for slices 2, 4 and 6.**

- **Identity and consent.** Generate from the same resolved draft, after an edit and undo before another claim, and after a different draft has claimed. Require fresh Review each time. Reject unused stale Reviews, and verify one member per fresh claim, stable positions and one transfer per distinct file and copy, including repeated slots. Exercise separate composers and sessions, credential and contract changes, closing, no-file jobs, and identical versus changed re-preparation after the stage lease expires.
- **Claim and grant races.** Race replay and two fresh Reviews for the same staged copy. Let the receipt arrive between Review and Queue for a share-only plan and for two transfer-authorizing plans. Include a ToAPIs receipt without an expiry field and verify the signed plan still matches when the copy status changes. If the reserver leaves, grant to the earliest eligible authorizer and check the first-use-only beneficiary.
- **Cancellation and custody.** Remove the last authorizer by Leave, receipt expiry and retirement of a different copy. Wake the dispatcher before the expiry timer. Verify zero grants or uploads, immediate line and stage release, unsent waiters and one terminal event per cancelled copy, including a cascade. Exercise Leave and key change for a waiter after grant. Stop the initiating member while its shared stream is active, fail the attempt and retry the same granted copy with the pinned stage and key. A remaining viable share-only waiter sends one model request.
- **Provider deadlines.** Use a Poyo.ai suffix-less UTC deadline and an explicit, zoned ToAPIs deadline. Cross them between Review, Queue and handoff, including an explicit receipt still usable after 60 minutes. Check missing or malformed Poyo.ai expiry, and ToAPIs malformed or zone-less expiry, with first use only when valid for the operation. Carry presence and validity through parsing.
- **ToAPIs receipts without expiry.** Keep the batch open past the former 60-minute cutoff and re-prepare the same attachment to identical bytes if its stage lease expired. From the unchanged draft, require another Review and consent, show the same copy as a reuse with no provider expiry supplied, and send one new model POST using the original receipt URL. Count zero extra upload POSTs, probes and retention reads. A changed draft that claims, a closed batch or a restart requires a new batch with fresh Review and transfer consent.
- **Retirement and replacement.** Verify that an ambiguous refusal or uncertain model outcome leaves the copy eligible. Race a verified failure identifying the copy as unreadable with model handoff in both orders. If retirement wins before first Queue, stale reuse terms claim nothing and send nothing. If it wins after claim but before handoff, affected jobs stop unsent. If handoff wins, track the sent job. A fresh Review identifies the replacement and its reason and asks for consent to the unknown ToAPIs upload cost. Verify that Queue sends nothing without that consent. With consent, replace only the stale or failed copy. Count zero automatic replacements or model resubmissions.
- **Capacity and history.** Race two fresh claims for the last place and replay a previous claim while full. Verify zero provider traffic or membership change for the refused claim. Free capacity through stop, upload failure, unresolved submission after handoff and restart. Keep a place for a stopped initiator until its granted copy settles. Retry the refusal into the same open batch with the same usable copy. Exercise more than 20 historical members, more than 20 active groups, and a group with more than 20 members reporting figures. Check bounded pages and strip figures, full totals and stable job navigation.
- **Recovery and diagnostics.** Lose an upload receipt, then succeed on retry. Crash at each send boundary and verify recovery sends nothing. Compare progress and reports across a grant-owner change and a numbered replacement at the same slot. Each identifies only the assigned copy. Count POSTs and diagnostic events and verify redaction of URLs, names and prompts.

Build order: 1 → 2 and 3 → 4 → 5 → 6. Run the [local checks](../README.md#development) and Chromium and Firefox built-app journeys for slices 2, 4, 5 and 6.

## Boundaries

- **Always:**
  - keep route handlers thin, `src/routes/activity/+server.ts` included, with orchestration under `src/lib/server/services/file-edit/` and `services/activity/`;
  - keep shared activity types in `src/lib/shared/activity/` and the strip in `src/lib/components/workspace/`;
  - keep tests next to the code, and browser tests in `tests/browser/`.
- **Ask first:** a second upload slot for either provider, raising the ToAPIs stall or receipt bounds without diagnostics evidence, any live upload or paid check, and persisting progress.
- **Never:**
  - retry or delay-then-resend a submission;
  - use an uncertain attempt's possible copy;
  - poll a provider for upload state;
  - carry provider text past the diagnostics redaction rules;
  - continue Leg A after the tab closes.

## Evidence

Documentation first read on 2026-12-08, with the owner-requested upload-only check on 2026-12-09. Re-read the Poyo.ai stream and ToAPIs upload, file-list and retention Markdown on 2026-12-10 at 23:08 UTC. Pins are SHA-256 of the response bytes.

| Source | Facts used |
| --- | --- |
| Poyo.ai [Upload File Stream](https://docs.poyo.ai/api-manual/file-series/upload-stream.md) `a451ed0045ffc5ab3ebedb8a17bdfdab7498a9484cfc54a0bd0ca36d9da52363` | One file per request. JPEG, PNG, GIF or WebP images have no stated size cap. Video is limited to 100 MB and audio to 30 MB. Available for 72 hours with automatic deletion and a suffix-less UTC expiry. Ten uploads per 60 s fixed window per user and endpoint. Recommends exponential backoff on rate limits. Business codes 400, 401, 402 (insufficient credits), 403, 404, 408, 429, 500 and 502. Timeout, request ID, idempotency, upload price and storage quota are unspecified. |
| Poyo.ai [Error Codes](https://docs.poyo.ai/api-manual/error-codes.md) `89d9ba01…82be` | `402 insufficient_credits_error`, `408 timeout_error`, `429 rate_limit_error`, `502 upstream_error`; no request-ID field. |
| Poyo.ai [index](https://docs.poyo.ai/index.md) `00d01043…086e` and [pricing](https://poyo.ai/pricing) | Per-key hourly, daily and total caps set by the account; 20 generation submits per 10 s; "Treat every submission retry as potentially new paid work". The pricing page's "free" notes are per-model reference inputs, not the upload routes. |
| `api.poyo.ai` DNS and response headers | Cloudflare addresses, `server: cloudflare`, `cf-ray`. |
| ToAPIs [Upload Image](https://docs.toapis.com/docs/en/api-reference/uploads/images.md) `add2b17523bc964d0dc7503f90d2c37742064b76788de4dd08b24b17d8778199` | 30,000,000 bytes. Returns `data.id`, `url`, `mime_type` and `size`. Documents use of the same URL in multiple requests. URL lifetime, price, rate limit and timeout are unspecified. |
| ToAPIs [Upload Video](https://docs.toapis.com/docs/en/api-reference/uploads/videos.md) `979b4fdb7814d6fa15be35f57ba7338aafd433b6b48994304e5f8dd5beb400ff` and [Upload Audio](https://docs.toapis.com/docs/en/api-reference/uploads/audios.md) `cd81bb124a165ef54fb15069d5f8f6381b2e432390defe67dbb706335362da5d` | Both document URL reuse and the same receipt fields as images. Video allows MP4, WebM and MOV up to 50 MB. Audio input limits are in [Uploads 2](SPEC-uploads-2.md). |
| ToAPIs [Rate limits](https://docs.toapis.com/docs/en/api-reference/rate-limits/async-tasks.md) `cb014bc1…d7a1` | Three account buckets, none naming uploads; `X-RateLimit-*` without units and `Retry-After`; 503 `rate_limit_unavailable`; backoff with jitter. |
| ToAPIs [Error reference](https://docs.toapis.com/docs/en/api-reference/errors.md) `73bdf2e2…0e1a` | `read_request_body_failed`; "exponential backoff with jitter and bounded retries"; the support checklist used in §6. |
| ToAPIs [file list](https://docs.toapis.com/docs/en/api-reference/account/files/list.md) `06684ccb2d320f85283c596389d3717af5ced64ea4fe821a7d3dea6437754ca2`, [get retention](https://docs.toapis.com/docs/en/api-reference/account/files/get-retention.md) `5119d36a145aa8151fe9cf7fb2c8f6629ed2903cce690c5b0e4eee00142a4230` and [set retention](https://docs.toapis.com/docs/en/api-reference/account/files/set-retention.md) `82f4bfbe5e8542022f731569df2e25ce47553f55541bfb3f0ca8e4d0833a0f2f` | Uploads are registered files. The platform default is 30 days. A custom retention is a positive integer of days up to the platform limit, or null to clear it. Cleanup is asynchronous. All three account routes require a System Access Token. The Access API documents `X-Request-Id`. |
| Bun 1.5.0 [fetch](https://bun.com/docs/runtime/networking/fetch) and `bun-types` 1.5.0 `globals.d.ts:2301-2323` (re-read 2026-12-20) | Timeouts through `AbortSignal`; Bun "only retries idempotent methods … never a `POST`"; the per-request `timeout` idle timer defaults to 5 minutes. |
| [Upload pricing check](decisions.md#upload-pricing-check), 2026-12-09 | Four small uploads per provider: no balance change on either, and Poyo.ai shows only whole credits. A repeated file is stored again under a new ID. Every ToAPIs upload returned `x-request-id`; Poyo.ai returned only `cf-ray`. Poyo.ai receipts expire 72 hours out; ToAPIs receipts carry no expiry. |
| Slice-3 loopback tests on Bun 1.4.5 (2026-12-10), `src/lib/server/providers/upload-connect.test.ts` and `upload-post.test.ts` | A refused connect (`ECONNREFUSED`) and a certificate the handshake rejects (`DEPTH_ZERO_SELF_SIGNED_CERT`, `CERT_HAS_EXPIRED`, `ERR_TLS_CERT_ALTNAME_INVALID`) fail before any body pull, and the server reads no request byte: row 3 counts them as not sent. `ECONNRESET` arrives both before any pull and after the server has read the request head, so it stays uncertain. With a reader at about 1 ms per 64 KiB chunk, a 24 MiB body's pulls led the reader by at most 5.3 MiB when the body was fully produced, inside the 8 MiB tail. On Bun 1.5.0 (2026-12-20) the same codes held, and three local runs led by at most 6.6 MiB. |
| Chrome [streaming requests](https://developer.chrome.com/docs/capabilities/web-apis/fetch-streaming-requests) and WHATWG [XHR](https://xhr.spec.whatwg.org/#the-upload-attribute) | "The fetch will be rejected if the connection is HTTP/1.x"; `upload` progress events with `lengthComputable`, `loaded` and `total`. |

Unknowns preserved:

- the providers' server-side upload timeouts, and Cloudflare's proxy timeout for Poyo.ai;
- whether upload request-ID headers (`x-request-id`, `cf-ray`) are documented or guaranteed on every response;
- ToAPIs upload pricing, its rate bucket and storage quota, and the units of `X-RateLimit-Reset`;
- Poyo.ai's upload charge, other than the owner's observation;
- whether a ToAPIs upload URL expires before the file is deleted;
- whether any connect failure is provably unsent beyond the four codes the slice-3 test settled on Bun 1.4.5 and still sees on 1.5.0; every other connect failure stays uncertain.

## Deferred

- **Server-side progress during cleaning.** It needs a second channel, and cleaning has no meaningful percentage.
- **Reusing a hosted copy across batches or restarts.**
- **Deleting duplicate ToAPIs copies.** It needs the key-writing System Access Token.
- **Cancelling a job after its upload starts.** Only a waiting job can leave the line.
