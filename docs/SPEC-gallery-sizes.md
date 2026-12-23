# Gallery at provider sizes

**Approved for offline implementation, 2026-12-15 (council).** The owner wants every documented image and video mode, resolution, size and ratio. Start with wide video. Apply [original delivery](SPEC-gallery-originals.md) to new claims as each path qualifies. This decision left production controls and coverage unchanged.

## HappyWan first

**Admitted 2026-12-18 in [#473](https://github.com/edbfi/siluet/pull/473).** [Both D8 Linux jobs](decisions.md#d8--linux-and-macos-only) [passed](https://github.com/edbfi/siluet/actions/runs/50312540476) on the admission candidate. The [calibration](#wide-video-memory-budgets) establishes budgets only.

Use the eight [Poyo.ai](SPEC-catalog-engine.md#poyoai-happywan-public-generation) and eight [ToAPIs](SPEC-catalog-engine.md#g11a-and-g11b--toapis-happywan) generation keys for Standard and Prime, including [ToAPIs references](SPEC-catalog-engine.md#happywan-public-references-on-toapis). Keep their existing input roles, 2–45 seconds, one MP4 and no last-frame JPEG. Keep [Smart duration on ToAPIs](SPEC-catalog-engine.md#smart-duration-on-toapis-happywan) on all eight keys. Send `-1` for Smart and store the same 45 s limit. At each of 480p, 720p and 1080p offer all six fixed ratios and Adaptive. Keep the 1080p 16:9 starting choice. Send `resolution` and `aspect_ratio` inside Poyo.ai’s `input`, or top-level `resolution` and `ratio` on ToAPIs. Send `adaptive` literally. Preserve a manual ratio through every tier change. Only the Poyo.ai Wan 3.0 and Prime frame keys use `adaptive` for automatic input matching under [G15](SPEC-catalog-engine.md#output-ratio-from-the-input-g15).

[ToAPIs](https://docs.toapis.com/docs/en/api-reference/videos/happywan/generation.md) (`ba08391f`, 84–105, 202–222) and [Alibaba](https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-api-reference) agree on all 18 fixed frames. At 1080p, 21:9 gives 2,206 × 946, 4:3 gives 1,664 × 1,248 and 3:4 gives 1,248 × 1,664. For [Poyo.ai](https://docs.poyo.ai/api-manual/video-series/happywan.md) (45–46, 57–70), label those dimensions as Alibaba’s. Both providers describe [Adaptive](https://poyo.ai/models/happywan/llms.txt) (77–80) without a pixel mapping. A source’s aspect limit describes the input alone. Editing and extension require Adaptive and keep their separate operation contracts.

## Seedance 1.0 Pro text

**Offline proposal, 2026-12-21.** Qualify 1080p for Poyo.ai `seedance-1.0-pro` text on `POST /api/generate/submit`. Keep production, 720p, Fast and first frames unchanged. Require the offline transport and [isolated storage](decisions.md#seedance-10-pro-text-trial) in the stamped candidate. Allow only that exact build to reopen its directory. Outside it, issue no trial claims. Apply the [version 1 local-only rules](#one-delivery-contract) in SQL and services, including replay, wallet checks, staging cleanup and existing files.

Use [OpenAPI](https://docs.poyo.ai/api-manual/video-series/seedance-1.0-pro.json) (`a4e78b7e`, 42–44 and 133–177) and the [model page](https://poyo.ai/models/seedance-1-pro/llms.txt) (`d1a8fc7e`, 20–23, 55–73, 145–146). Offer 5 or 10 seconds for 43 or 86 credits respectively. Preserve D4, price consent and the text request shape. Start at 1080p for 5 seconds in the candidate. Keep 720p selectable at both durations with its existing Save terms. Never send a ratio. Expect one video under G7. The example MP4 gives no codec guarantee.

For both durations [BytePlus](https://docs.byteplus.com/docs/en/modelark/model-pricing.md) (`ef7df80f`, 275 and 297–304) shows 1,920 × 1,088, 1,664 × 1,248, 1,440 × 1,440 and 2,176 × 928. Treat the longest edge and largest area as independent inferred bounds. In Review name BytePlus, explain that Poyo.ai chooses the frame, and disclose capture, preview, export and charge risks. Predict no exact size. Bind the 5 and 10 second Pro lists at 1080p and the model evidence. Changed evidence withdraws new 1080p approvals.

Follow [single delivery](#one-delivery-contract) with a version 6 reader. Reserve `original-shared-single-v6` for this operation at 1080p. Require a sealed empty input list even on replay. Reject every other version in this reader and v6 in all HappyWan readers. Issue only the current catalog revision and also read trials sealed at `695a325`, whose Pro entry is identical. Pin the operation, evidence, zero input tags, 10-second Save limit, budgets and disclosure. Preserve all earlier readers, including the 720p row digest. Refuse missing, crossed or altered claims without fallback. Keep HappyWan on its own versions with the 45-second contract. Use a distinct frozen D6 AVC SDR profile with `saveBounds(10)`. Refuse field coding. Bound both displayed and progressive coded frames to 2,176 px per edge and 2,088,960 pixels. Retain the 64 MiB preview, 4 MiB movie header, 512 MiB capture and the ordinary one-second allowance. Support other in-bounds frames. Keep complete oversize originals for warned export.

Apply [the proof gates](#proof-before-admission) with the following fixtures. Prove 5 and 10 seconds through Review, wire and claim. Exercise replay and restart at 10 seconds. Test the four documented shapes at 10 seconds. At 11 seconds use synthetic 2,176 × 960 and 960 × 2,176 fixtures with all maxima together, including 660 video samples and 567 AAC samples at 960 samples per frame and 48 kHz. Check each limit one over, cropped padding and SPS disagreement. Use an ordinary 11-second, 64 MiB 1,440 × 1,440 control.

On both hosted Linux jobs require isolated verification within 128 MiB, automatic Save and offline delivery in Chromium after key removal and restart, byte-identical download and warned export of oversize originals. Measure playback and seek in all required engines at both extremes. Apply the [existing wide ceilings](#wide-video-memory-budgets) by orientation, workload and outcome. Keep four-stream and mixed qualification on the larger shared workload. Require council review before changing any ceiling or admitting a new refusal. Require both jobs to pass on a separate admission commit before opening 1080p in production, moving the G16 default or removing the one D blocker.

**Pro trial suite, 2026-12-22 (council).** Until a build enables the trial, run its [direct tests](decisions.md#seedance-10-pro-text-trial) in a stamped disposable copy with `scripts/ci/qualify-seedance-pro.ts`. Linux x64 qualification includes them.

### Automatic Save for Pro trials

**2026-12-22 (council).** Replace the [Save hold](decisions.md#seedance-10-pro-text-trial) with ordinary [automatic Save](decisions.md#d9--save-automatically) for a build whose active stamp matches the trial. `activeSeedanceStamp` stays null in the repository, so production is unchanged. The archive builder must also set it before the archive can save a trial.

**States after completion.** Before it, a trial shows the ordinary checking, resting and ended states.

| Stored state | What moves it | Page | Jobs filter | Activity |
| --- | --- | --- | --- | --- |
| Due, claimed or in backoff | Worker, up to three tries | Waiting to download, or Saving to Gallery | Active | Saving |
| Captured, unverified | Local check | Original saved · Verification pending | Active, Saved | Completed |
| Verified | Remove or file loss | Saved | Saved | Saved |
| Outside limits | Remove | Original saved · Preview unavailable, with the reason | Saved | Completed |
| Damaged | Another download while tries remain, then Retry | Original saved · Damaged | Active, then Needs attention. Also Saved | Saving, then Failed |
| Disk full at preview | Free space, then local preview retry | Original saved · Verified | Needs attention, Saved | Failed |
| Gallery file lost, original intact | Local Retry | Original saved · Verified | Needs attention, Saved | Completed |
| Both files lost | Retry with a new read | File unavailable | Needs attention | Completed |
| Read paused | Retry | Download paused | Needs attention | None |
| Key removed or replaced | Nothing, even if the same key is entered again | Download waits for the original API key | Needs attention | None |
| Failed, or disk full at capture | Retry with a new read, after freeing any space needed | Download failed | Needs attention | Failed |
| Broken seal, missing binding or several files | Nothing | Not saved · this video is outside the Gallery profile | Needs attention | Failed |
| Result expired, no original | Nothing | Not saved · the provider link has expired | Needs attention | Completed |
| Removed | Download again until the result expires | Removed from Gallery | All only | None |
| Removal incomplete | Retry removal | File removal incomplete | Needs attention | None |
| Damaged binding suffix or foreign stamp | Nothing | Download paused | Needs attention | None |

At the link deadline, eligible Saves that are paused or waiting for a key become Download failed. Before it, Retry checks a paused task itself. After it, a paused task needs Refresh before Retry (council). After a key change, Retry stays closed.

A crash during a transfer costs one try. A crash after the capture commits costs none.

**Authority.** Existing checks cover each step unless marked new.

| Step | Check |
| --- | --- |
| Claim | `claimStaged`: current credential revision, then `currentOriginal` for seal, stamp and task. New: in a stamped build, `saveIntentEnabled` admits a row with the v6 binding prefix only when `originalWorkEnabled` does |
| Each hop | `authorize` in `single-capture.ts`: the same, plus attempt, charge and both deadlines. Shutdown aborts the transfer |
| Commit | `originalRecords.publish`: claim, seal, stamp, task, credential revision, attempt and charge |
| Classification | `checkReview`, `currentDelivery`. New: `videoProfile` selects the Pro limits |
| Retry, preview retry | `currentOriginal`. Retry also needs the original credential revision |
| Recovery read, Refresh | `currentRead`. A Save read adds `ownsAttempt` and `currentStatus`. New: a Pro reader in `poyoJobs` |
| Remove, export | `ordinaryOwner`, `deliverCurrent`. [Local only](#one-delivery-contract) |

Expiry blocks every new hop. The commit checks neither expiry nor shutdown, so a transfer that started in time may finish.

The archive already routes every Jobs read through `seedanceRequest`. It accepts only the fixture task, key and preload, so Refresh cannot reach live Poyo.ai.

**Limits.** Transfer keeps the 512 MiB [capture budget](#one-delivery-contract). `seedanceProPreviewTrial` already enforces the [Pro preview limits](#seedance-10-pro-text). Save sets no level, bitrate or reference-frame cap. A Level 6.2 pass shows only that the parser accepts it. Every Pro fixture is Level 4.2 Constrained Baseline.

**Must stay impossible.** Break each guard once in a disposable copy.

- *Work by another build.* Unstamped and foreign builds request and publish nothing. A foreign build may only do local cleanup: return a claim, free settled disk reservations, clear uncommitted or replaced files, mark lost files as unavailable and finish a removal (council). An unstamped build may also count a crash or refuse the Save locally. The [`s16` marker](decisions.md#nano-continuation-storage-on-layout-v16) keeps production out of the directory, so excluding v6 there would change its SQL for rows it cannot open.
- *Reading an open trial.* Ordinary polling, Refresh and Retry send nothing while it waits or runs. The ordinary reader accepts completed tasks only. `jobStatusClosed` must keep waiting and running trials closed before a read is reserved, because a refused read still pauses the job and stops its own reader. Only `readSeedanceTrial` may check an open trial, on [its own timer](#stamped-archive-for-pro-trials) in the stamped archive (council).
- *Crossed limits.* v6 refuses a HappyWan-only frame or length. Every other version keeps its own limits.
- *Downloading an intact stored file again.* Restart after the commit and repeat the handoff. A damaged capture may be fetched again within its tries.
- *Saving under another credential revision.* Change the key before the claim, at a redirect and during the body.
- *Renewing an expired link or result.* Refresh and recovery reads never do. Explicit Retry may read again until the result expires.
- *A production change.* The rendered null-stamp SQL matches the parent commit.

Also test expiry before a redirect and during the body, shutdown after the last byte, an attempt replaced before commit, and Refresh racing the recovery read.

**Slices.** One PR each, in order. Each slice that adds a trial test file updates the list in `qualify-seedance-pro.ts`.

| Slice | Change | Tests |
| --- | --- | --- |
| 1. Pro limits | `auto-save.ts` | Under the hold, classify the four examples, both extremes and one over each limit |
| 2. Pro reader | `providers/poyo.ts` | Exact task and model. Nothing reaches it yet |
| 3. Open Save | `set-retry.ts`, `extension-trial.ts`, `tracking.ts` | Every state and guard above, including both kinds of damaged binding. Count one claim after a restart |
| 4. Recovery | None expected | Crash at each write, replacement and removal across builds |
| 5. Stamped archive | `prepare-capture-fixture-build.ts` and the archive’s runtime | The builder sets the stamp, the archive sends a trial and checks its status, and one browser journey saves it. See [its plan](#stamped-archive-for-pro-trials) |

Slice 1 is safe alone. **Only slice 3 lifts the hold.** It opens the hold, completed-task reads, page and lists in one commit and updates the hold and list entries in `decisions.md`. With the hold open and reads closed, a restarted worker claims and releases the job in a loop. Without slice 2, a restarted Save pauses.

**Measurement.** Before slice 3 merges, save both extremes once through the real worker locally. Before admission, make the [hosted measurements](#stamped-archive-for-pro-trials) under the [gates above](#seedance-10-pro-text).

### Stamped archive for Pro trials

**2026-12-22 (council).** Complete the disposable `seedance-pro-candidate` archive so one 1080p trial can go from the composer to a saved, playable file. Everything stays on the loopback fixture. Production keeps `activeSeedanceStamp` null.

**Status, 2026-12-22.** The archive sends, checks and saves a trial. Its [hosted measurements](#stamped-archive-for-pro-trials) passed. Production admission still needs the points under **Accepted for this archive** and any owner-approved [paid sample](decisions.md#docs-first).

**Sending.** `issueSharedClaim` issues the dispatch proof only when the claim’s stamp is active. A trial never joins a draft, and `claimDraftMember` refuses every v6 job. Queue still checks the composer’s revision, fingerprint and terms in the claim transaction, after replay. A trial with no dispatch start was never sent, so settle it as interrupted, live in `finishDraftSend` and at startup in `recover`, before the general rule. Do nothing without an active stamp.

Each Review queues one trial. A second deliberate Review may queue another.

**Automatic checks.** A second `createPolling` instance calls `readSeedanceTrial`. The [pair timer](SPEC-happywan-last-frame.md#capture-and-recovery) solves problems a trial lacks: a shared Refresh slot, model list freshness and private links for two files. The reader reports **sent**, **later** with the next eligible time, or **refused**.

| Case | Behavior |
| --- | --- |
| Cadence and rest | [G13e](decisions.md#status-check-cycles-g13e): every 2–5 seconds for ten minutes, then five minutes’ rest and five of checks |
| Provider limit or delay | Later, at the time the shared query limit or `Retry-After` allows. Keep the ordinary error backoff |
| Late, early or backward clock, also during a rest | Send only if the row is due in an open span. Otherwise later, at the latest of its due time, its last update and the end of the rest |
| 401, 404 or unknown status | Checks stop for good, also after a restart. The page gives the reason |
| Completion, failure or three days | Checks end |
| A storage error or clock change during a check, also while reading the key | Later, after at least two seconds |
| A completed reply that cannot be used | Check again after the ten-second reservation, within the ordinary cycle |
| No authority, listed below | Refused. The timer stops. The page asks for a missing key. For a broken seal, a draft member or a withdrawn preload it still says checking |
| Restart | `resume` arms the stored due time |
| Shutdown | Cancel timers and wait for a sent check. Drop its reply. The next start reads again after the ten-second reservation |
| Refresh | Not offered or mentioned while a trial is open. A posted Refresh sends nothing. Ordinary Refresh returns after completion |

`jobStatusClosed` keeps guarding ordinary reads. The page ignores it for an open trial that `isOpenProTrial` accepts. Lists use `originalWorkEnabled` in every build.

**Stamp.** The builder writes `<commit> <tree> seedance-pro-candidate` into the constant, the preload record, the Queue option, the `wide-source` file and the `s16` marker.

- *Startup.* The server refuses a malformed constant or a preload with another stamp. Storage compares the marker before opening a database. Another archive, an ordinary build and an ordinary directory are all refused.
- *Each claim.* Dispatch, checks and Save compare the row’s sealed stamp with the constant. A foreign row inside the directory follows [the rules above](#automatic-save-for-pro-trials).

**Must stay impossible.**

| Never | Guard | Test |
| --- | --- | --- |
| A real request | Startup needs the preload and a loopback host. Every path uses the bound transport | Start without the preload. Replace `fetch` while running, then try a trial, a file upload and ToAPIs Connect |
| A send without a fresh reviewed claim | The proof binds job, seal, key and exact request. The composer check refuses an old Review | Change each one. Queue an older composer Review, also after its tab closes |
| A send from an unstamped build | No active stamp, no proof | Supply the trial option anyway |
| A second send | `beginDispatch` needs an unsent row. Replay only returns the job ID | Replay Queue. Kill the server before, during and after the send |
| An unsent trial shown as possibly sent | No dispatch start | Shut down, fail storage and crash between claim and dispatch. An ordinary job beside it stays uncertain |
| A trial in a draft | `claimDraftMember` | Queue from the composer and from a tab without one |
| A check without authority | `readSeedanceTrial` checks the row, key and preload | Missing, replaced or re-entered key, draft member, broken seal, damaged binding, foreign stamp, withdrawn preload, past three days |
| A production change | The constant stays null in the repository | Compare null-stamp SQL, unstamped results and the client bundle with the parent |

**Browser journeys.** Add `seedance-pro.spec.ts`, reusing `happywan-polling.spec.ts` for restarts, `verifiedH3` for playback, seeking, ranges, download and export, and the marker cases in `pair-storage.spec.ts`.

1. Queue from the composer, answer not started, running, a 500 error, running and finished, and restart once while running. After Save, remove the key, restart with the provider offline, and play and export the same bytes.
2. Return an oversize original. After key removal and a restart, make its warned export and compare the bytes.

**Hosted measurements.** `measure-wide.ts` already verifies both extremes within 128 MiB. `qualify-wide.ts` also builds this archive. Both hosted Linux jobs run:

| Workload | Build | Where | Limit, landscape / portrait |
| --- | --- | --- | --- |
| Every journey in `seedance-pro.spec.ts`, unmeasured | This archive | Chromium, x64 and arm64 | Pass on the first attempt |
| Automatic Save | This archive | Chromium, x64 and arm64 | Server 320 / 320 MiB |
| Playback and seeking | Ordinary, with a seeded file | Chromium on both. Firefox and WebKit on x64 | Browser 2304 / 2208 MiB |

`qualify-journeys.ts` runs the unmeasured journeys after the HappyWan pair ones, beside the local MP4 journeys. A unit test refuses a Pro spec file or journey missing from its list. The two measured rows are part of `wideCases`, with the 11-second [Pro extremes](#seedance-10-pro-text) and [existing ceilings](#wide-video-memory-budgets). Each reading needs its exact clip and fresh processes. A Save also needs 660 video and 567 AAC samples and two balance readings. That makes 26 cases in Chromium and 17 elsewhere.

[Linux Qualification 51158716815](https://github.com/edbfi/siluet/actions/runs/51158716815) passed on `6f2cfe4d55ae7f7cac0ce53c5ddc25ba0f829324` on 2026-12-22, in 124 minutes on x64 and 41 on arm64. First-attempt peaks in MiB, landscape / portrait:

| Workload | x64 | arm64 | Limit |
| --- | --- | --- | --- |
| Automatic Save, server | 195 / 186 | 200 / 200 | 320 / 320 |
| Playback, Chromium | 854 / 829 | 829 / 802 | 2304 / 2208 |
| Playback, Firefox | 1084 / 1115 | – | 2304 / 2208 |
| Playback, WebKit | 1440 / 1465 | – | 2304 / 2208 |

**Slices.** One PR each, in order. Checks land before sending, so no sent trial is left unchecked.

| Slice | Change | Tests |
| --- | --- | --- |
| 5a. Stamp and transport | Archive builder | Marker cases for this, another and an ordinary build. The first row above for a file upload and ToAPIs Connect. Queue still withholds the send |
| 5b. Checks | `tracking.ts`, `seedance-status.ts`, `job-snapshot.ts`, `rows.server.ts`, `message.ts`, `set-retry.ts` and its two list readers. Builder passes `offlinePro` | Every timer row and every refusal above. Lists agree with the page. Queue still withholds the send |
| 5c. Send | `shared-video-claim.ts`, `derived-video.ts`, `draft-queue.ts`, `draft-batch.ts`, `draft-send.ts`, `image-job-store.ts` | The other rows above, the first row again with a trial, then both journeys |
| 5d. Measurements | `wide-measurement.ts`, `qualify-wide.ts`, `guarded-journeys.ts` and browser specs | Reject a missing, repeated or oversized reading |

In `decisions.md`, 5b updates **Pro trial lists** and **Standalone Pro status in tests**, and 5c updates **Pro dispatch and tracking** and **Standalone Pro submission in tests**, whose invalid start time then settles as interrupted instead of unknown. Each also updates the matching sentences in the section above.

**Accepted for this archive.** A seal broken by hand stops the timer while the page still says checking. Trials take no place in the draft queue. While other composer requests hold all 20 places, one from the composer is still refused. If the opening balance, the provider’s answer or an interruption cannot be stored, the page says **Submitting** until a restart. A crash after the recorded start then says **May have been submitted**, even if the request never left. Production admission first needs these cases settled without a restart, a manual recovery check for a provider pause, a visible stopped state for every lost authority, and a limit on repeated unusable replies. It must also tell a key file that cannot be read for a moment from a missing key. A clock a day behind also delays the next check until the stored time, and an open trial has no Refresh.

All four slices are free of provider charges. Any [paid sample](decisions.md#docs-first) needs the owner.

## What the creator sees

1. Choose HappyWan, 1080p and **Adaptive**. **Review** says “The provider chooses the frame based on your inputs and prompt.” Show no predicted dimensions or fixed-frame inference on Adaptive. For a fixed choice show the published size and source when available. Explain charge risk, capture and disk limits, preview limits and offline export. Keep existing pricing, D4 and consents. Replace any obsolete warning that an oversized preview leaves the file with the provider. **Queue** sends once.
2. Follow automatic Save in **Jobs**. Open a verified result in **Gallery**. Show its actual dimensions. Browse private image thumbnails and video posters with a play symbol. Keep the symbol alone until a successful viewing supplies a poster. A missing tile never fetches the original.
3. Open detail and choose **Load video**, play and seek at the original aspect ratio. If decoding fails, say “This browser can’t play this video.” Keep **Download**, **Download to chosen file** where supported and **Export on this machine**. None needs a working preview. Keep thumbnail and original reads separate.
4. For a complete unsupported file show **Original saved · Preview unavailable** with the reason in Jobs. Offer [explicit export](../src/routes/jobs/JobOriginals.svelte) only as a `.bin` with a warning that it could be unsafe to open. Never render it inline. Distinguish damage, failed capture and missing originals. Preserve [recovery and removal](SPEC-gallery-originals.md#3-capture-and-classification).

The administrator manages free space in the private data directory and removes unwanted exports separately. Show the export location. On shortage show **Free space and retry** while retrieval remains possible. Never evict originals or require model-specific settings.

## One delivery contract

For new HappyWan generation after the [ToAPIs refresh](SPEC-media-catalog.md#toapis-seedance-26-flash-on-23-december-2026), require `shared-original` version 8, kind `single-video`, with the `original-shared-single-v8` binding. Keep the Poyo.ai rows and revision from v7 and renew all eight ToAPIs row digests. Pin the full 21-choice contract digest per operation. When a re-pin changes those digests or signed evidence, issue a new contract version and preserve each earlier reader and its original terms. Check all 18 fixed frames against the published dimensions for each key. Missing or changed evidence closes all 21 choices on that key, including Adaptive. Never fall back to ordinary Save.

For the [separate closing link](SPEC-catalog-engine.md#happywan-separate-closing-link) keep the current version. Only the signed request encoding changes. Require the same operation digests, evidence and delivery terms. Seal the two input tags in starting and ending order, including repeated links, and check both against the result. Preserve all earlier readers.

Use canonical lowercase UUIDv7 with a 48-bit server Unix timestamp in milliseconds, variant `10` and 74 cryptographically random bits independent of creator data for all new shared Review and job IDs. Jobs created seconds apart can share a timestamp prefix. Use the final eight random hex digits for their short labels and filenames across Jobs, Activity and Gallery. Preserve older labels and use full IDs for actions. Recognize the UUID version and any delivery marker in SQL and services even if other fields disappear. Keep legacy, global trial, Seedream and H3 issuers separate. Dispatch by an exhaustive server map of sealed issuer, contract version and delivery kind. Keep single, set and layer tokens disjoint from one another and the earlier issuers. Extend [H3’s identity checks](SPEC-gallery-originals.md#h3-max-delivery-by-job) across both providers. Sign the exact operation, evidence, wire choices, result roles and count, delivery and preview versions, budgets and displayed terms. Bind sensitive inputs by digest. Recheck at claim. Seal the provider, API and submission origins, correlation fields, frame and reference counts and digests, and Save duration. Seal the job and acknowledged task separately. Require both seals to agree after acknowledgement. Compare the same immutable fields on every database transition. Check the actual dispatch against the signed request and credential revision. Reject stripped, crossed or unknown claims without fallback. Require sealed input tags on versions 2 through 8, including an empty list for text, even on local replay.

**Earlier claims.** Reject unused earlier approvals as stale. Authenticate claimed Queue replays against issued terms without a provider call. Reject changed owner, agreement or consent. Preserve ordinary UUIDv4 claims for their issued lifetime. Keep the version 2, 3, 4, 5 and 7 readers for jobs already issued, including dispatch, tracking, link access and Save under their original terms. Never pair a binding from one version with another version’s evidence.

Version 1 came only from offline builds. Keep its original operation digests and `original-shared-single-v1` binding for authenticated local Queue replay, with or without input tags. Never issue or reactivate v1, even in a fixture build. Jobs, Activity and workers must refuse dispatch, polling, status refresh, provider link reveal, recovery, preview retry and any new provider download. Preserve acknowledged tasks, pending Save intents and existing files across restart. Keep normal crash accounting for interrupted transfers and mark an interrupted submission without a task as uncertain. Allow authenticated local download, export and removal of existing verified files. Skip v1 staged work. A committed v1 replacement stays private until Remove. Release its staging reservation on restart because it can never resume writing or replace the primary. Its bytes still count against free disk space.

Apply expiry by provider in SQL and services for authorized work. For Poyo.ai stop at the earliest of reported expiry, three days from submission (creation if absent) and 24 hours from the first link observation for this Save. For ToAPIs use its reported expiry and task retention rules without the Poyo.ai cutoffs. Reject unknown providers and malformed clocks. Test both sides of each deadline, including recovery after restart.

Check the raw result count and roles before download. Keep each adapter’s identity, expiry, address, redirect and recovery rules. Recheck authority at each retrieval hop and capture commit. Share [transfer and disk reservations](SPEC-gallery-originals.md#h3-max-delivery-by-job) across routes. Start with H3’s 512 MiB each for capture and export, 512 MiB free floor, 6,340 MiB staging queue and existing deadlines. Release the transfer slot before classification. Authenticate thumbnails, ranges, downloads and exports for the signed-in owner and current revision. Preserve [no-store and browser read budgets](SPEC-browser-key.md#media). Verify integrity independently of provider access.

Select verification by media structure and measured resource limits. For AVC SDR cap display at **2,206 px per edge and 2,088,960 pixels** together, covering the [G14](SPEC-catalog-engine.md#g14c--documented-1080p-sdr-text-frames) extremes in either orientation. Check every cropped SPS against the sample entry. Compute uncropped width and height in pixels as 16 times the macroblock columns and rows for progressive frames. Bound both edges and their product. Refuse field coding for this profile. Test excessive padding hidden by cropping. Measure decoder memory with macroblock padding in both orientations. Cap coded frames at 2,208 px per edge and 2,119,680 pixels to cover 2,208 × 960 and its transpose. Test playback of the padded 21:9 fixtures at the AVC level their encoder emits. Keep all other D6 checks including 64 MiB, 4 MiB `moov` and the signed per-mode duration (45 s plus 1 s here). Try playback for every verified shape, even one missing from the table. A larger delivery keeps its original within capture limits.

Next apply the same split to D5 stills, sets, layers and other video profiles. Derive named and custom sizes, ranges, steps and valid combinations from each pinned contract. Independently qualify all four HappyWan [extension keys](SPEC-video-extension.md) at 480p, 720p and 1080p with Adaptive only and explicit 2–45 s for one-way requests. Qualify edits separately. Recompute G15 and G16 defaults across eligible choices. Test full enums and range boundaries through Review, wire validation and offline export. Preserve positions and atomic compositions. Measure larger transfers, decoding, reads and exports wherever documented results need them. Preserve D5 full decode and D6 real-sample gates for new structures. Never grant another operation’s authority from a shared verifier.

## Proof before admission

Follow the [wide video measurement rules](decisions.md#wide-video-measurements) on both hosted Linux jobs. Record the commit, tree, build mode, runner, versions and invocation for each first-attempt result. A skipped, retried or missing measurement invalidates the run.

Build two archives from that commit with the offline transport required in both. For `shared-control`, disable only new shared issuance and run the ordinary 46 s automatic Save and mixed controls. After shutdown check UUIDv4 and absence of an original claim. For `shared-video`, keep production issuance unchanged. Check both commit, tree and mode stamps. In the candidate, verify the operation contract, job and task seals and the 512 MiB capture. Keep the [historical ToAPIs calibration digest](SPEC-catalog-engine.md#g11a-and-g11b--toapis-happywan) independent of new operation pins.

- Reproduce the three fixed and three adaptive omissions per key. Test all 16 × 21 selections, exact requests, changed pins, replay and legacy twins. Test crossed claims, missing markers, key rotation and extra raw results. Reopen v1 fixtures with and without tags and prove local replay with zero provider traffic. Reject replay without tags on every later version. Exercise [D2](decisions.md#verification-by-contract-family) per provider family. Regenerate picker and [coverage](SPEC-catalog-engine.md#the-tag-blocking-count). Reconcile [96 restored choices and the remaining C and D holds](catalog-engine-inventory.md#happywan-generation). Test adjacent jobs with identical timestamp prefixes through selection, download, export and removal.
- Run playable 45 s fixtures at the three new fixed shapes, a synthetic 2,048 × 1,000 adaptive result and both orientations at the resource extremes. Test padded coded frames, SPS mismatch, exact and over every [HappyWan bound](SPEC-catalog-engine.md#g11a-and-g11b--toapis-happywan), unknown length, interruption, disk pressure and removal. At 46 s exercise 2,760 video and 2,317 AAC samples (960 at 48 kHz), then one over each limit. Prove offline byte identity after key removal and restart, playback and decoder refusal, poster failure, ranges, sign-out and cross-origin denial.
- With offline providers, repeat isolated verification, automatic Save, four streams and [H3 mixed qualification](SPEC-gallery-originals.md#h3-max-qualification) with wide clips and an export in progress. Keep the 128 MiB isolated verifier cap. For each padded wide orientation measure standalone browser playback and seeking. Record the browser peak separately from the mixed run and calibrate it as its own workload. At each wide extreme test the 46 s, 64 MiB all-maxima fixture with a 4 MiB `moov` and both sample maxima. Include a separate unknown-length 512 MiB capture during the mixed export. On one commit compare ordinary 1,920 × 1,080 delivery with captured wide delivery. Record the workload difference. Pin fixture digests, waits, timings and separate mixed server, offline server and browser peaks under [the calibration rule](SPEC-gallery-originals.md#seedream-memory-budgets). Leave the earlier workloads and ceilings intact. Use the [calibrated ceilings](#wide-video-memory-budgets) per workload and column, set at 1.5 times the higher Linux peak across required browsers, rounded up to 32 MiB. Apple Silicon stays release-only.

## Wide video memory budgets

Use [Linux Qualification 50283621711](https://github.com/edbfi/siluet/actions/runs/50283621711) on `6cd00baacfdb69c4ca981a8015a8a2dc7af4da1f`. The [first-attempt readings](../scripts/gallery/wide-figures.json) cover Chromium on both architectures and Firefox and WebKit on x64. Only Chromium measures automatic Save. Apply the [ceilings](../scripts/ci/wide-memory.ts) in MiB to each measured workload separately.

| 46 s frame | Playback browser | Four streams server | Save server |
| --- | ---: | ---: | ---: |
| 2,206 × 946 | 2304 | 320 | 320 |
| 946 × 2,206 | 2208 | 320 | 320 |

All three engines played the clips. A future 46 s decoder refusal needs a separate Linux measurement before qualification can pass. The 45 s cases still check playback or eligible refusal without a memory reading.

Mixed runs overlap two image transfers and a 257 MiB export. The ordinary control uses two 64 MiB videos at 1,920 × 1,080. The wide runs capture a second video of 512 MiB after the first 64 MiB video.

| Mixed delivery | Server | Offline server | Browser |
| --- | ---: | ---: | ---: |
| Ordinary | 1472 | 1024 | 4032 |
| Wide landscape | 1504 | 864 | 4064 |
| Wide portrait | 1440 | 960 | 3616 |
