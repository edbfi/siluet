# Siluet decisions

## D1 · One creator on one machine

Approved by the owner on 2026-11-21. Siluet serves a single creator over loopback. They supply their own API credentials, choose when to spend on their provider account, and control their locally saved media. Keys stay on the server side of the local application. The selected provider receives the inputs required for the requested operation.

Keeping credentials, charges and files under one person's control avoids shared billing and asset permissions. The tradeoff is that the creator works on the machine running Siluet. Access from another device would require a new product decision.

A successful first session takes a creator from selecting a model and understanding its required inputs to submitting a generation, following the job, saving the result and finding it again when they reopen Siluet. If acknowledgement is lost, Siluet must distinguish an uncertain submission from a confirmed provider failure. The creator decides whether to risk another charge.

### Credit estimates

Calculate estimates locally so creators can review spending offline. Publish public rates through the repository to limit traffic to each provider. Show an unknown total when the price evidence is 30 days old or the rates do not cover the selected options. On 2026-12-01 the owner confirmed that a published maximum counts as known for Queue and skips unknown-price consent. Review labels it "at most N credits". A Poyo.ai feed's evidence date is its confirmation: the latest check that the pinned catalog revision is still the newest upstream. The commit date remains the source date. An installation gets later confirmations only through `pricing:refresh`, and should refresh before the expiry that Review shows. A Poyo.ai confirmation later than the local clock is ignored, so the rates age from the source date. Keep any provider-reported charge separate from the estimate. A before-and-after wallet reading shows account-wide movement during a batch. Top-ups, reservations and other clients can change that balance. Show the movement separately from settlement and withhold comparisons for overlapping batches.

An unresolved Poyo.ai submission may still debit the same wallet after a key change. While its outcome is unknown, withhold later wallet comparisons across key revisions, with no time limit (owner reconfirmed 2026-11-24). The provider’s media retention period gives no deadline for settlement. Estimates and provider-reported task credits remain available independently.

A derived Poyo.ai row quotes only from a feed with its price basis, `pricing/v1/poyo-basis.json`, from the same source and paired by revision and body digest ([spec](SPEC-catalog-engine.md#pricing)). A refresh replaces neither cached file when the published basis is invalid or unpaired, and refreshes the feed alone while no basis is published. The first published basis was bundled on 2026-11-29 (revision `053ca47`). A derived row whose rate and digest the bundled basis carries quotes offline; the rest stay unknown-price. Readers refuse a revision that loses a rate, so at the same upstream revision `publish.sh` keeps each published rate its paired basis binds, with its digest, after `main` stops deriving that rate. It also keeps a published rate that neither basis digests while the candidate only adds keys to it, so `h3-max`'s 1080p tier waits for the next upstream revision. Re-pending the row withdraws it from Review before the revision changes. G7b's feed and basis were re-bundled on 2026-11-30 at the same revision, so 13 + 33 = 46 derived rows quote, and each other queued derived operation keeps its named disposition in `unpriced.ts`. From G7c, a queued operation quotes once its rate is published and re-bundled, with operation-scoped keys for edits; a published maximum counts as a quote, and the rest stay named in `unpriced.ts`. G7c's rates were re-bundled on 2026-11-30 from `pricing-data` `8599cfe` at the same revision (78 rates, 75 digests): 75 of the 87 queued operations quote, five of them as a maximum at their preselected options (the four Flare and Sunburst models and `ideogram-v4.6-edit`), and the other 12 keep their named dispositions. On 2026-12-04 both feeds were re-bundled from local runs in the one v1 format: Poyo.ai at `30fb3ca` (122 rates, 119 digests), which adds G8's frame rates, G8b's reference rates and H3 Max's 1080p, so every queued derived operation without a named disposition quotes. On 2026-12-08 the Poyo.ai bundle was re-bundled in place at the same revision, to 128 rates and 125 digests, when five text-to-video keys came to queue on vendor frame bounds, because a newly queued row needs its rate to quote, and again to 132 rates and 129 digests when Seedream 5.0 Pro's text and edit and Wan 3.0's two reference keys came to queue. Until a publish adds those keys at that revision, `pricing:refresh` reports a revision conflict, so dispatch `pricing.yml` after merge. The total stays unknown where a rate does not cover the options, and any provider-reported charge stays separate from the estimate, as the first paragraph of this section says.

Each provider publishes one feed format: `pricing/v1/poyo.json`, with `poyo-basis.json` and `LICENSE.poyo` beside it, and `pricing/v1/toapis.json`. Siluet is unreleased, so it keeps no earlier format, migration or fallback (owner, 2026-12-04). A published or cached file this build cannot decode counts as absent, and the bundled rates stay in use. ToAPIs rates are read from each model guide's embedded quote data and checked against the rounded price the page shows, or against its Common Cost Example where the table shows "Quoting…". The Seedream 5.5 and Seedance 2.5 guides and the conversion page are required. Every other per-request image guide is best effort: a guide that fails is a gap in that run, and its model stays unknown-price. A model page is compared only with the same model's page, so a gap is never a rollback. Seedance 2.5 is quoted by video input and resolution. A ToAPIs image request quotes its model's rate at the billed tier. References the rate covers add nothing, and each further reference adds the guide's stated charge; where no source prices it, as on rows that include one reference, the total is unknown with consent, because ToAPIs bills input images. Grounding on is unknown. Shipped Seedream 5.5 quotes its 3K tier. `toapisPriceScope` gives Review's scope sentence, the public advertised global-site rate, and for Kling and Qwen, whose rates depend on the account's pricing region, says an account's rate may differ. For derived rows, a known global-site estimate with this regional disclosure can queue without a separate price acknowledgement. An unknown total requires explicit consent. There is no live pricing read: the documented catalog needs a System Access Token that can also write keys, and it cannot estimate totals. Refresh the bundled ToAPIs rates by copying `pricing-data-toapis:pricing/v1/toapis.json`.

### Poyo.ai attachment pricing

**Owner direction, 2026-12-06.** The owner reports extensive Poyo.ai use without a separate charge for attaching photos or videos. For Siluet’s existing local-image edits and local still-frame video requests, show the model operation’s price and describe uploads as transfers. Reserve unknown-price consent for the model operation. The Poyo.ai upload contract still gives no tariff or zero-price guarantee. Its documented insufficient-credits response and the wallet observation rules still apply. ToAPIs keeps its own pricing rules. [Approved amendment](SPEC-poyo-attachment-pricing.md) · [Upload contract](https://docs.poyo.ai/api-manual/file-series/upload-stream)

### Owner sign-in

Claim one owner with a single-use console token, then set a local password and optionally enroll an authenticator. Settings can link OIDC and direct LDAP independently to that owner, with guided OIDC setup for Tinyauth, Authelia and authentik. Authorize method changes by reauthenticating through a currently enabled method, including enrolled MFA. Before activating a new or replacement binding, complete a sign-in through that exact candidate. Before disabling or replacing a method, also require fresh proof through a method that will remain enabled. One sign-in can satisfy both checks when the same method and configuration survive the change. Remove the local password hash and revoke its sessions when the creator disables password sign-in. Bind the single-use, short-lived proof to the initiating browser session, exact change and the configurations being verified. In one transaction consume the proof, apply the change and enforce the last-method check. An explicit offline host recovery restores access to the existing studio. Bind OIDC to issuer and subject and verify signed authentication time for sensitive changes. Bind LDAP to an immutable directory ID over validated TLS. Apply enrolled MFA to all methods. Verify that a Tinyauth username cannot be reassigned before relying on its subject.

Deferred on 2026-11-22: external OIDC and LDAP sign-in move to the backlog. Tinyauth linking remains blocked on subject evidence.

### Browser credential

Agreed with the council on 2026-11-25, delegated by the owner. Browsers send a host's cookies to every port, so Siluet never authenticates with a cookie. A non-extractable WebCrypto key, usable only by Siluet's origin, signs single-use challenges for a short-lived in-memory bearer, one server session per key ([spec](SPEC-browser-key.md)). Each claim and sign-in rotates the key, so a sign-out and sign-in cut off a copied profile or backup; amended on 2026-11-26 before v0.1.0, reversing #71's deferral. Declined: per-installation `*.localhost`, signing every request. Costs: private screens need JavaScript; media links fail outside the app; clips buffer (≤64 MiB); a new port or cleared site data, and the upgrade, need a sign-in; each sign-in writes IndexedDB once, and a crash between the answer and that write signs the browser out.

### No native tools

Siluet ships, provisions and calls no native tool or helper, and adds no package for work the stack already covers (Bun, SvelteKit, TypeScript, sharp, Turso with Drizzle, Panda with Ark UI). ExifTool is a test-only CI oracle. Supported platforms are Linux and macOS (D8).

### Uploads in the background

**Owner decisions, 2026-12-08.** Spec: [upload activity](SPEC-upload-activity.md).

- **Queue when ready.** Queue works while files are still being prepared, and the tab queues them once they are ready. It queues only if the final Review's [acceptance terms](SPEC-upload-activity.md#acceptance-terms) match what the creator accepted. Any difference shows the normal Review, with zero bytes sent. The tab must stay open until preparation ends. This narrows "Review binds the exact bytes" to those terms.
- **Where it shows.** An always-visible studio activity strip, plus per-file progress on Jobs.
- **Waiting in line.** A second job waits for its provider's upload slot ("Waiting for the upload slot") instead of "Upload busy · nothing sent".
- **Robustness.** Siluet respects each provider's limits and pushes timeouts as far as the evidence allows, since ToAPIs uploads can be very slow. It retries a failed upload up to five times without hammering the provider, and records each failure so it can be reported to the provider's support. The submission is still sent once.
- **More scope.** A [log view](SPEC-diagnostics.md) and [local video](SPEC-uploads-2.md) (Uploads 2) are specified separately, and each goes through council.

**Council answers, round 1 (2026-12-08, unanimous).** The owner's open questions went to the council, which answered them as follows.

- **Leave the line.** A waiting job can leave the line, in slice 4 and only while `waiting`. It is one fenced transaction to `unsent` with stop `cancelled`, releases the claimed stages and sends nothing; a job whose upload already started answers so. It is the way out after a key change or when scratch is full. Other cancellation stays uncommitted.
- **ToAPIs bounds.** Keep 120 s stall and 300 s receipt, with the receipt widened for the buffered tail. Raise them only on diagnostics evidence of real uploads going over.
- **Order.** Strict first in, first out per provider, paired with Leave the line, and first in, first out across providers for the shared dispatch buffer.
- **Event names.** The diagnostics registry's `upload.*` names govern; upload activity defines when each fires.

**Owner answers, 2026-12-09.**

- **Poyo.ai retries.** The [attachment pricing](#poyoai-attachment-pricing) decision extends to retried uploads, including retries after an uncertain attempt, with no extra consent. Review still says that up to 5 retries may leave extra copies with Poyo.ai.
- **Wallet comparisons.** Left to the agents; the owner noted that the provider, not Siluet, is the source of truth for remaining credits. Comparisons are informational. An uncertain Poyo.ai upload withholds its own job's comparison, and a later job's only if that job's wallet interval overlaps the span from the first uncertain attempt to 10 minutes after the last, across key revisions. The same applies to an `upload-unknown` job whose model request was never sent. An uncertain submission keeps the indefinite rule. Why: under the old rule one transient 429 hid every later comparison indefinitely, and the provider's balance stays authoritative either way. [Spec](SPEC-upload-activity.md#what-a-retry-means)

**How it fits the stack.**

- **Leg A** (tab to server). The tab sends each file with `XMLHttpRequest` for `upload.onprogress`. Over Siluet's plain HTTP/1.1 loopback listener, `fetch` has no upload progress, and Chrome rejects a streaming request body. The XHR sender shares the sign-in wrapper's session core, so the browser-key bearer rules exist once.
- **Leg B** (server to provider). Progress counts what Bun's `fetch` pulls from Siluet's multipart `ReadableStream`. Pulls lead the wire by the socket buffer, so the figure is "sent" until a "Finishing upload to {provider}" step.
- **Transport.** Progress sits in an in-memory map and is never persisted. Tabs poll a small `GET /activity` through the authenticated `fetch`, about once a second while work is active. SvelteKit needs no new transport, and `EventSource` could not carry the bearer.
- **UI.** Ark UI's `progress` renders the bars with Panda tokens. The owner chooses the visual direction from Impeccable mockups.

### Upload pricing check

**2026-12-09, owner-requested, no generation.** Each provider received four uploads through its documented route: a 42,031-byte JPEG twice, a 31,452-byte MP4 and a 64,044-byte WAV. Balances were read before, right after and 7 minutes later.

- **No charge observed.** Poyo.ai stayed at 3,526 credits. ToAPIs stayed at 9,816.48 remaining and 193.52 used, which matches the recorded spend. Poyo.ai reports whole credits only, so a charge under 1 credit per upload would not show.
- **Repeats are separate files.** Both providers stored the repeated JPEG as a second file with its own ID.
- **Receipts.** Both reported `audio/wav` for the WAV and `video/mp4` for the MP4. Poyo.ai returned `expires_at` 72 hours out and served files from `storage.tempfile.dev`. ToAPIs returned no expiry and served files from `files.toapis.xyz`.
- **Request IDs.** Every ToAPIs upload carried `x-request-id`. Poyo.ai carried `cf-ray` and no rate-limit headers.
- **Evidence.** The raw record is kept privately on the owner's machine, outside Git, in `~/.local/share/siluet-evidence/uploads-2026-12-09/`. The ToAPIs balance needs a System Access Token, which Siluet never stores.

## D2 · Full image and video model coverage

Approved by the owner on 2026-11-21. Siluet aims to support the image and video models of ToAPIs and Poyo.ai, including the operations and input options each exposes. A creator can use either platform independently. Text prompts, captions and other documented inputs belong to the image or video operation that accepts them. Standalone text models and other non-media model catalogs are outside this scope.

Track coverage by provider, model and operation so that one supported model cannot be mistaken for support for a provider's entire catalog. Official provider sources establish capabilities. Record gaps and unknowns explicitly. This is the coverage target for future modules.

### Verification by contract family

Amended by the owner on 2026-11-22. D2 targets every documented image and video model without testing each one. A contract family shares a provider, route, request envelope, acknowledgement envelope, status and recovery flow, result envelope, and Save contract. Its representative gets offline fixtures for each of these cases:

- acceptance
- confirmed rejection
- uncertain submission
- throttling
- expiry
- failed download
- replay across restart

It also gets one built-app journey that ends in a verified Save and reopens the result offline from the Gallery. Each input class is tested once per family. A capability unique to one model gets its own slice.

Another operation in a verified family becomes **contract-covered** once it passes mechanical validation against the pinned Poyo.ai catalog or a curated ToAPIs descriptor with a drift check. Operations that fail it stay pending or unknown. A contract-covered operation can Queue only when all of these hold:

- D4 allows the operation.
- The price is known (a published maximum counts), or the creator accepts an unknown one.
- A qualified Save check (D5 or D6) covers the output. Otherwise Siluet fails closed.
- On ToAPIs, the key's inventory lists the model.

Review names the verified model on the same path and the schema date, and states that the model was not tested individually.

Live billable calls need express owner approval. Paid checks have standing approval within the cap [below](#docs-first). A new family whose responses cannot be authored from documentation may use one cheapest call, and its redacted response becomes a fixture.

### Docs first

Directed by the owner on 2026-12-04: rely on the providers' API documentation. A documented resolution and ratio is the expected frame when it fits Gallery. Review states the Save limit and warns that a larger clip is charged and not saved, and D6 still checks the file. WebM and 10-bit HEVC/HDR output belong to v0.1.0, and each blocks the tag until Gallery saves it. Paid checks may settle a documentation gap, such as a missing maximum duration, a result example that names no file or accepted file types, and may fetch a WebM or HEVC sample. The owner's standing approval covers at most 500 credits total per provider across all paid checks for v0.1.0. Before each call, the agent running it totals that provider's recorded spend, confirms the new check fits the remaining allowance, and gives the owner a heads-up. A check settles a fact only when the provider's response states it, and each is recorded beside its adapter test with its date and credits. A gap that a check cannot settle becomes a listed gap ([D11](#d11--v010-waits-for-full-d2-coverage)).

**Vendor frame evidence, 2026-12-08** (owner delegation to the agent for Poyo.ai video frame sizes). Where Poyo.ai states no frame for a model, the model maker's own documentation may bound it: each bound cites its pages and is limited to the tiers and ratios those pages state for that mode, a cell outside them stays held, and `catalog:drift` watches every source. Poyo.ai does not confirm that its route matches the vendor's, so the bound is a ceiling, not a promise: Review keeps its Save-limit warning and D6 still checks the file, so a mismatch fails Save rather than mis-charging. Why: it is the only free evidence for these rows, and paid checks could cover only a few of them within the allowance.

Two extensions of the rule, delegated by the owner and approved by the agent on 2026-12-08, each still inside Siluet's frame bound and D6:

- **A follow value.** A vendor's words for one mode may tie `auto` or `adaptive` to the starting frame. The value is offered only at tiers whose starting-frame shape fits Siluet's bound, and Review says the claim is the model maker's, not Poyo.ai's. Wan 3.0 and its Prime offer `adaptive` on their frame rows at 480p and 720p on Alibaba Cloud's guide, which says for each frame mode that "the model automatically matches the aspect ratio of the first frame". The API reference words it more softly ("automatically recommends a suitable aspect ratio based on the input media proportions and intent"), so the guide's per-mode words are the evidence.
- **A ratio for an unexcluded mode.** A vendor's mode-agnostic "aspect ratio of the generated video" may stand for a mode the vendor does not exclude. It is recorded as an inference and applies only at tiers where a frame bound fits D6. Review says only the model maker ties the ratio to that mode. Wan 3.0's two reference rows queue their five ratios at 480p and 720p. 1080p stays held because no source states reference mode's 1080p frame: Runware's table for width-and-height calls lists 1648 × 1248 at 1080p ~4:3, within 1% of the area cap, and an unheeded ratio could come out at 21:9, about 2,520 px wide, a ratio the API reference also lists though Poyo.ai does not offer it. A pinned source stating reference mode's 1080p frames within D6, or an owner-approved paid check, reopens 1080p.

`catalog:drift` reads the guide's mode sections and the API reference's mode rules and ratio parameter whole, after stripping markup such as the per-request trace ID, so a restriction added to a mode is drift even where every quote still stands.

### Largest output by default

Directed by the owner on 2026-12-01: "The model should always default to the largest output available." Every derived Poyo.ai row and every shipped composer starts on its largest resolution or size tier, and every other option keeps its default ([spec](SPEC-catalog-engine.md#largest-output-by-default-g16)).

- **A tier is a stated number.** A tier label (`4K`, `1080p`) or a pixel area ranks, while `auto`, `adaptive` and ratio presets do not. Custom width and height are not a tier and are never preselected, even where a custom size equals or exceeds every preset (`ideogram-v4.6`, `minimax-h3-image`, Flare and Sunburst).
- **Verified cells only.** A default is never a cell Siluet cannot verify: Kling 4.0 defaults to 8K only at `1:1`, and video never defaults to a held cell.
- **Nearest tier on a fallback.** When a later choice refuses the tier, the composer moves to the nearest allowed tier, and a tie goes up, so a tier the creator lowered on purpose stays low.
- **Ties in area go to the closer ratio, then schema order.** `gpt-image-1.5`'s square default becomes `1024x1536`, and the creator can still choose 1:1.
- **The price rise is accepted.** Unknown-price consent stays where no rate is published. H3 Max's 1080p has been priced since the 2026-12-04 re-bundle at `30fb3ca`.

Rejected: computing the default in each composer (duplicated logic, more browser code, and the server would not validate the starting request); a Review line saying Siluet chose the largest output (the tier and the price already show it); falling back to the largest allowed tier (it overrides a tier the creator lowered).

### Output ratio follows the input image

Directed by the owner on 2026-12-01: where an operation takes an input image and offers an aspect ratio, the output follows that image, exactly or as closely as the model allows. On the same day the owner narrowed it to the ratio: "I was more thinking of the aspect ratio, not the output size of the image." G15 never chooses a size, pixels or tier; G16's largest tier stays ([spec](SPEC-catalog-engine.md#output-ratio-from-the-input-g15)).

- **Reference 1 or the starting frame sets the shape**, and only a local file's staged copy makes it known. Siluet never opens a link: fetching one would reveal the owner's address to a third party.
- **A documented follow value wins**, and an undocumented `auto` loses to the closest offered ratio when the shape is known.
- **The creator's choice sticks.** A chosen ratio is never overwritten; Match applies the suggestion on request.
- **ToAPIs Seedream 5.5** matches the local reference at the selected resolution tier. Its page documents no follow value.

Rejected: any `auto` wins (those sources promise nothing about the input); preselecting an exact custom size at the preset's area (it locks out other tiers on `flux-3-klein-edit` and has no stated price on `gpt-image-2-edit`); fetching a link for its shape; a pixel suggestion on ToAPIs Seedream 5.5 (it would choose the output size).

### ToAPIs model inventory

Agreed with the council on 2026-11-22; lands with the catalog engine. Siluet keeps one shared inventory snapshot per provider, origin, scope and credential revision, with its check time and exact model IDs, and replaces it atomically. A model is listed, absent from a fresh snapshot or unknown. The inventory varies by account and group, and a listing is not evidence of entitlement, D4 compatibility or pricing.

### Poyo.ai video family

Approved 2026-11-22 under the owner's delegation to council and orchestrator. One adapter serves Poyo.ai `POST /api/generate/submit` video: Bearer JSON `{model, input}`, the shared acknowledgement, the shared status route, one video file and D6 Save. Each model is a typed descriptor of its reviewed inputs, D4 field and rate key, so the catalog engine can add rows as data. H3 Max text-to-video is the verified representative for the prompt, enums and integer `duration`, with partial coverage: from G7 it offers Poyo.ai's documented 5–15 s, 480p, 768p and 1080p, six fixed ratios and prompts up to 50,000 code points, holding two 1080p area-tier cells. G14a qualifies 1080p at 21:9 for text generation. G7 verifies `wan3.0-text-to-video` for booleans and optional `seed`, and `wan2.5-text-to-video` for free text under Siluet's 4,000-byte envelope, each on the derived path with the seven D2 fixtures and a built-app journey. With them, 25 derived text-to-video rows queue, closed-absent rows after the D4 acknowledgement, each offering only its documented frame cells within Gallery's caps, and since the 2026-11-30 re-bundle each quotes Poyo.ai's published price. G8 verifies H3 Max's first and first-and-last frames from public HTTP(S) URLs on the derived path, beside its shipped text-to-video, and 34 more Poyo.ai frame keys queue: those that follow their starting frame within each tier's shape bound, with Siluet's framing expectation bound at Review, and those whose page ties the chosen ratio to image mode on their text cells. Queuing link frames on input-following rows, whose shape Siluet cannot check, was decided on 2026-11-30 by the orchestrator under the owner's delegation and confirmed by the owner on 2026-12-01 ([spec](SPEC-catalog-engine.md)). G8c adds local JPEG or PNG frames on all 36 frame keys that queue links, qualified on H3 Max ([spec](SPEC-catalog-engine.md)). G8b verifies H3 Max's ordered image references from public links (1–9 in `reference_image_urls`) and queues eleven more reference keys where the model's own source, or for Wan 3.0's two the model maker's pages under the vendor frame evidence rule, ties the ratio to reference mode, binding Siluet's frame expectation at Review; `auto` and `adaptive` stay unknown. G8d adds local JPEG or PNG references on H3 Max, uploaded before one video request, behind a separate charge-risk acceptance ([spec](SPEC-catalog-engine.md#local-reference-images-on-poyoai-h3-max-g8d)). Video and audio references and the other operations stay pending. A Poyo video job has no correlation ID, so job code tells a video job (`video_terms` or a legacy `business_id`) from a ToAPIs correlation, and the ten-minute first status-check span runs from the durable acknowledgement. A 403 `permission_denied_error` is a permission refusal that keeps the saved key. Any uncertain Poyo job withholds later wallet comparisons. Rates come from the `h3-max` entry of the feed, and without it, or without the selected resolution's rate (H3 Max 1080p before upstream `30fb3ca`), the total is unknown and needs consent. [Spec](SPEC-poyo-first-video.md)

### ToAPIs text-to-video admission

**Delegated by the owner and approved by the agent, 2026-12-08.** Rules for ToAPIs text-to-video pages, as the [G11a admission review](SPEC-catalog-engine.md#video-save-limits) applies them:

1. **One output.** A page with no count field, no stated count for any of its IDs and no multi-output prose counts as one output per request. A reviewed note binds the page and the status guide's `result.data[0].url` reading, `catalog:drift` reports a change to either, and the re-pin that records it drops the note until a review rebinds it. Review says the count is unstated and that a multi-clip result saves nothing while ToAPIs still charges. Why: it mirrors G7, and a paid check cannot prove a count.
2. **Uncorrelated recovery.** A page without `client_business_id` lookup may queue only if it names or links the status route and meets every other admission fact. It uses the G10a image recovery: one POST, a lost acknowledgement stays uncertain and is never resubmitted, and Review warns that ToAPIs may charge for a clip Siluet cannot find. No page that names or links the status route states MP4 output, so the first rows come through rule 3.
3. **Container by paid check** (added 2026-12-08 under the same delegation). When an exact ID's API page does not state its container, a paid check under [docs first](#docs-first) may settle it for that ID alone. The check is the ID's cheapest text-to-video request. Each attempt is sent once and never resubmitted. Any later paid attempt on the same ID needs the owner's express approval, whatever the first attempt's outcome, and a heads-up is never enough. Before asking, finish the read-only recovery the task ID allows and name the evidence gap that remains. The guide estimate counts as spend until a read of the same task carries settled amounts or a confirmed zero refund, not a status label alone. The check settles MP4 only when the acknowledgement carries a task ID, a submit object the page's submit rule accepts (`generation.task`; `video` only on pages that document it, with matching `id` and `task_id` where both appear; either on Wan 3.0) and the exact model, and the completed read carries the same ID, `object: "generation.task"`, the exact model, `result.type: "video"` and one `result.data` item whose `format` is `mp4`, compared case-insensitively and not trimmed, and D6 parses the file. A MOV goes to the owner as a Save blocker, a missing `format` is a listed gap unless a second hold keeps the operation Blocking, and anything else leaves the ID held ([outcomes](SPEC-catalog-engine.md#video-save-limits)). The note binds the record and the page and status-guide digests, and a re-pin of either drops it. A check on one ID never stands for another that shares its page. Why: the status guide allows MP4 or MOV, so only a response can settle it. A sibling ID is a separately priced model whose response the page does not show. [Wan 3.0](SPEC-catalog-engine.md#video-save-limits) is the first case. Its page says `generation.task` “usually”, but `wan3.0-video`'s check was acknowledged with `video`, so its submit rule accepts either. #159's rule barred ordinary polling after that acknowledgement; the task was recovered under the read-only recovery step instead, and the amendment adopts that evidence: the check settled MP4 on 2026-12-08. Why adopt a check under a rule corrected after its result: a second paid attempt would repeat the same request for the same answer, and the charge was already settled. The limit: a check is adopted this way only when its body was exactly the prescribed one, one POST was sent, recovery was read-only, and every identity fact passed except the acknowledgement's object label.

### H3 Max local reference charge risk

**Owner decision, 2026-12-07.** On the exact Poyo.ai H3 Max local-reference operation, the creator must check an initially unchecked acceptance on the current Review before Queue can send anything. It states that Poyo.ai may charge for the generation and that the result may exceed Gallery’s Save limits. This applies at every quote. An unknown generation price requires its own acceptance. G8d enables local Queue on that key after fixture qualification. [G8d spec](SPEC-catalog-engine.md#local-reference-images-on-poyoai-h3-max-g8d)

### Source-video duration and billed seconds

Owner request, 2026-12-06. Video edit, reference-to-video and extension modes record their source limit, output limit, combined media budget, billing unit, rounding evidence and settlement fields for the exact provider, model, route and operation. A provider or routing service must not inherit another model's billing formula.

For Wan 3.0 reference generation, Poyo.ai uses `wan3.0-reference-to-video` with `input.reference_video_urls` on `POST /api/generate/submit`. ToAPIs uses `wan3.0-video` or `wan3.0-video-prime` with `video_list` on `POST /v1/videos/generations`. Their documented reference rules allow up to 15 seconds of source video and 30 seconds of source plus output. A 15-second source leaves 15 seconds for output. ToAPIs probes reference duration for input billing. Provider rounding and rates stay route-specific. [Poyo.ai Wan 3.0](https://docs.poyo.ai/api-manual/video-series/wan-3-0-video.md) · [ToAPIs Wan 3.0](https://docs.toapis.com/docs/en/api-reference/videos/wan3.0/generation)

ToAPIs Seedance 2.5 edit sends `video_with_roles` with `duration: -1`. The route documents 2–15 seconds per video clip and output that follows the input, with an official 50 MB per-file maximum and a 100 MiB platform media-preparation ceiling. The model guide advertises editing up to 30 seconds, and upstream BytePlus documents a 4–30-second edit source. Siluet keeps the source conflict visible, recommends 4–15 seconds for a future measured local source, and uses a 15-second provider Save limit for new jobs. A 15-second source plus matching output accounts for 30 seconds of media handled. ToAPIs pre-authorizes an estimated token deposit using the 30-second auto maximum, applicable input duration and a 10% buffer, then settles on reported `usage.total_tokens`; the exact edit charge, duration rounding and source soundtrack behavior remain unknown. Public URLs are never fetched or probed. [Seedance edit](SPEC-seedance-video-edit.md) · [ToAPIs generation](https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation) · [ToAPIs pricing](https://docs.toapis.com/docs/en/api-reference/videos/seedance/pricing) · [ToAPIs actual cost](https://docs.toapis.com/docs/en/api-reference/account/pricing/actual-cost)

Local media is measured after preparation and before transfer under the exact route's input profile. A public URL receives only syntactic validation and a disclosed documented-bound estimate. Unknown billing uses the existing consent path. Review distinguishes an unmeasured public URL from provider-reported settlement in Jobs. Queue resolves hard duration constraints or records a per-mode decision before enabling the operation. Gallery checks the returned file against the output limit stored with the job, including the one-second container allowance. Nano-GPT's mode and separate estimate/final-cost presentation are UX inspiration only. [Nano-GPT video generation](https://docs.nano-gpt.com/api-reference/video-generation)

### Browser projections share repeated values

Agreed with the council on 2026-12-04 (client trim). D2's coverage grows the derived rows the browser bundles, and the client budget's policy trims what it can before the budget rises. So each browser projection states a value repeated across rows once:
- A property every row shares, or a default most rows take, goes in `shared`. A projection with one provider states it there once: `shared.key = { provider, route }` on queue rows. Picker rows carry no provider yet; the first that needs one states it as `shared.provider`.
- A repeated property goes in `tables`, and each row holds its index.
- A property has one home, never both.

The reader expands each row once, at module load, with today's values and property order, so consumers and the stored `image_job.contract` key bytes are unchanged. [`projection-tables.ts`](../src/lib/shared/media-catalog/projection-tables.ts) defines the format. New browser projections use it from their first commit.

For the Poyo video composer, `poyo-video-queue.json` stores the field names once per cell table and each offered combination as values in field order. The browser calls `expandVideoComposerRows` to restore the cell objects before expanding the rows. This reduced the H3 widescreen build’s emitted JavaScript and CSS from 667,222 to 659,478 bytes under the existing 653 KiB budget. [Video composer encoder and reader](../src/lib/shared/media-catalog/video-cells-projection.ts)

### Uploads 2 pulled forward

**Owner decision, 2026-12-08.** Local WAV and MP4 inputs ([Uploads 2](SPEC-uploads-2.md)) move ahead in the roadmap: a local WAV on ToAPIs Seedance 2 Mini first, then a local MP4 source for the Seedance 2.5 edit. Each still pairs its cleaner and upload route with one reviewed Video Studio operation.

## D3 · Local persistence with embedded Turso and Drizzle

Approved by the owner on 2026-11-21. The first approved feature that needs persistence will use embedded Turso through Drizzle ORM. An embedded database keeps setup local to the creator’s machine and requires no separate database service. Drizzle gives the TypeScript application typed queries. Each module’s spec will define the data it needs to retain.

### Layer storage

The [Kling ordered image set](SPEC-kling-ordered-image-set.md#result-and-gallery) introduces private member files, their names and atomic manifest publication. Layer decomposition extends that manifest with placement and identity, as agreed on 2026-11-22. Gallery stores the base image and each layer as private files, and the database keeps a manifest of order, placement, identity and each file's digest. The layer spec defines any additional names for the base and layers. Siluet stages the whole item before publishing it and reconciles orphaned files on restart, so Gallery never shows a partial decomposition.

### Delivery and migrations

Before the first release, fresh installations use one transactional schema. Startup and stopped-service recovery refuse a development installation before opening its database or taking its recovery lock. Keep its directory as a backup and choose a new empty directory. CI creates a fresh database and checks its DDL fingerprint, seeds, constraints and recovery behavior. Once a schema ships to users, changes must preserve their installations.

### Image polling window (G13c)

Agreed with the council on 2026-12-01. Automatic tracking of an image job ends at its provider's window: 300 s for ToAPIs and 120 s for Poyo.ai. 300 s is twice Kling Image 4.0's "one 8K image about 2.5 minutes", the same 2× the 600 s video window gives Poyo.ai's "Videos: 90-300 seconds". A longer window only adds status reads, so it applies where the provider documents them as free: ToAPIs says "Querying does not charge, add charges, refund, or recalculate using current model prices". Poyo.ai's documentation does not say, so its window stays 120 s until the owner decides. The evidence sits with `imagePollWindowMs` in `src/lib/server/db/poll-windows.ts`.

`poll_deadline`'s CHECK accepts exactly 120 s or 300 s from the job's base, so either provider can use either value, and text that merely starts with a number is refused. A NULL deadline represents a job with no recorded polling window. Automatic reads stop and manual Refresh remains available. A later window, such as Long Image's "up to about 12 minutes", needs an approved schema change. On 2026-12-01 the owner moved Poyo.ai to 300 s too. The window is now the first span (G13e).

### Status-check cycles (G13e)

The owner directed on 2026-12-01: check for 5 minutes, take a short cooldown, then start the next 5-minute cycle, "respecting the API providers' APIs". Agreed with the council the same day.

- **Cycle.** The first span ends at the job's stored deadline `d0` (300 s for images, 600 s for videos, 120 s on images acknowledged earlier). Then a 300 s pause and a 300 s span repeat, measured from `d0`. A pause makes no automatic read, so a result that lands in one waits at most 5 minutes, or none with Refresh; only a provider `Retry-After` makes it longer. `src/lib/server/db/status-cycle.ts` computes the cycle from stored values, so a restart or an upgrade recomputes it with no migration, and a closed app makes up no missed span.
- **Ends.** Automatic reads end at a terminal state (batch settlement and watch reads continue), a read pause, a stored expiry or the provider's documented retention from acknowledgement. Poyo.ai `index.md` §8 (SHA-256 `00d01043d96b1829b480fd771e9f0a4ea8c343136881cd5957227152d3b6086e`, fetched 2026-12-02): "Generated media files · Stored for **3 days**, then automatically deleted"; `task-management/video-status.md` (`4ab63b2677026a2f01d47c196003e50591c19693723598082eb759bba2d0b2a4`): "Generated videos are accessible for **3 days** after creation". ToAPIs `tasks/image-status.md` (`b04bbdc8…`) and `tasks/video-status.md` (SHA-256 `36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63`, re-read 2026-12-09, line 561): "Generated videos are retained for **30 days**". The expiry guard is defensive: ToAPIs' video page says `expires_at` is "only returned on completion", and Poyo.ai returns none.
- **Refresh.** An ordinary delay after an automatic in-span read stops at that span's end, captured when the read is reserved. So in a pause, after an automatic read, a later next read comes only from a provider `Retry-After` or the shared gate; Jobs then names the held button and its time. Refresh, Check submission and Save are one read each, start no span and throttle themselves as before (2–5 s, 5–10 s, or 10–15 s for a running ToAPIs video). Jobs shows a pause only when a timer will end it; a hold reaching the end shows the end instead.
- **Reads and limits.** Within a span, Poyo.ai is read every 2–5 s and ToAPIs every 5–10 s, and a ToAPIs video every 10–15 s once its stored state is running ("Wait 10-15 seconds"), so its first `in_progress` read lags by one interval. A stuck Poyo.ai job reads about 514 times an hour on average (900 at most), about 37,000 times over 3 days (65,000 at most), and Poyo.ai's status-query billing is undocumented; the owner accepted this. Every read passes the shared gate of 2 query starts per second per provider (7,200 an hour). A status 429, including Poyo.ai's `code: 429` on HTTP 200, raises that provider's gate by the interval times 2 to the count of consecutive 429s, at most 60 s; any other read resets the count, and a `Retry-After` is honoured uncapped.
- **Terms.** "Pause" is the gap between spans; "cooldown" stays a read hold; "read pause" stays a 404, authorization or unknown-status stop.

## D4 · Optional filtering on media requests

Siluet uses a fixed default for image and video generation and edits so switching models keeps the single creator’s chosen filtering policy. The composer sends `input.enable_safety_checker: false` to Poyo.ai and `disable_nsfw: false` to ToAPIs. On eligible ToAPIs accounts and regions the latter permits fallback. Show known schema conflicts before queuing. Preserve a rejection because dropping a field and resubmitting could change the result and incur a second charge.

Poyo.ai's state comes from the pinned catalog:

- A declared `enable_safety_checker` is compatible.
- A closed schema without it means filtering is provider-fixed.
- An open schema without it is unverified.

The owner approved two exceptions on 2026-11-22:

- **ToAPIs.** When acceptance of `disable_nsfw: false` is unconfirmed, Siluet may queue after Review discloses that. It still sends the field and never resubmits without it.
- **Documented provider-fixed filtering.** Siluet may queue only after the creator acknowledges in that Review that the provider filters and Siluet cannot send the toggle. That acknowledgement is bound to the Review like spending consent.

Siluet omits a field the schema forbids only on that acknowledged path. It never drops a field the provider accepts.

Revised by the owner on 2026-11-26: Siluet sends the field on all models, documented or not. Where the provider does not document it, Review says the field is undocumented and its acceptance and effect are unverified. An open Poyo.ai schema without the field therefore queues like an unconfirmed ToAPIs row. A closed schema that excludes the field keeps the 2026-11-22 acknowledged omit path, because the published schema forbids it; whether the provider would refuse it is unverified (orchestrator's reading of the owner's intent; the owner confirmed on 2026-11-26 that these rows count). A D4 exception does not stop a row from counting as verified or contract-covered.

## D5 · Verify Gallery images before saving

A damaged image can have valid dimensions and headers. Gallery needs a complete pixel decode and access to decoder warnings. Bun 1.4.5 exposes metadata and encoded output. Use sharp with libvips to verify every pixel within the size limits and reject warnings before publishing the original PNG, JPEG or still WebP bytes.

On 2026-11-26 the owner asked Gallery to support every output size the providers offer. The catalog engine raises the image dimension limits here, the 32 MiB encoded-image limit, the transfer deadline and the browser's private-media read limits ([browser key](SPEC-browser-key.md)) to fit the documented maximums, with budgets measured across provider transfer, verification and authenticated Gallery reads. D6's video limits rise the same way. An undocumented maximum stays unknown and keeps the current cap. Maximum-size fixtures must save, reopen and download in Gallery.

### Gallery image limits (G13)

Amended on 2026-11-28. G13 delivers 20 MP, and [G13b](#gallery-image-limits-g13b) covers `kling-4.0-image` 8K. Gallery saves images up to 20,000,000 px and 80 MiB and holds a complete image up to 25,000,000 px as unsupported. One image verifies at a time beside two transfers.

`budget.test.ts` measured peak RSS in a fresh Bun process per scenario, in CI run 46160075711 on head `a213fe1c` with Bun 1.4.5, one run per runner. Each ceiling in `budgets.ts` is 1.5 × the worse runner, rounded up to 32 MiB, and the test derives it again from [`budget-figures.json`](../src/lib/server/services/gallery/budget-figures.json). The x64 runner in `checks` runs the same test against these ceilings on every push, so it is gated, but its figures are not recorded: prek hides a passing hook's output, and GitHub shows job summaries only to signed-in viewers.

| Scenario | Linux arm64 (MiB) | macOS arm64 (MiB) | Ceiling (MiB) |
| --- | --- | --- | --- |
| One 16 MP save at the old bound | 156 | 91 | 256 |
| 20 MP stored RGBA PNG | 269 | 184 | 416 |
| 20 MP q100 4:4:4 JPEG | 224 | 132 | 352 |
| 20 MP lossless RGBA WebP | 417 | 409 | 640 |
| 20 MP 16-bit RGB PNG | 139 | 74 | 224 |
| 25 MP image held as unsupported | 197 | 110 | 320 |
| Two WebP saves | 500 | 484 | 768 |
| Four reads of an 80 MiB file | 486 | 365 | 736 |
| Combined worst case | 924 | 540 | 1,408 |

Linux arm64 is the `Media cleanup (ubuntu-24.04-arm)` job. The macOS arm64 figures were measured in the historical `native-owner (macos-15)` job, and the current workflow records the same budget suite in `macOS (darwin)`. The combined worst case runs two transfers, one verification, two held 80 MiB reads and one D7 cleanup at once, after two finished reads. Read memory is bounded by the two server read permits, each holding one verified file buffer until its response ends, plus garbage collection: a finished read's buffer stays resident until it is collected, and the read and combined figures include those buffers.

Bun 1.4.5 drops a `Content-Length` set on a JavaScript stream body. The image GET streams its verified buffer so that the read permit spans the body, so it sends `X-Siluet-Length`, the exact length of the verified body. HEAD reads no body and keeps `Content-Length`. The tab reserves `X-Siluet-Length`, else `Content-Length`, else the kind's limit. A malformed Siluet value reserves the kind's limit, a value over it makes the file unavailable, and a body longer or shorter than declared fails as a failed read. `Blob` and `Bun.file` bodies keep `Content-Length` but give the route no point at which to release its permit. G14a applies the same streamed-length policy to video. The full `200` and ranged `206` GET responses send the exact body length in `X-Siluet-Length`. The `206` response also sends `Content-Range`. HEAD and `416` are bodyless and use `Content-Length` for the full size and zero respectively.

### Gallery image limits (G13b)

Amended on 2026-11-30. Poyo.ai `kling-4.0-image`'s `text-to-image` and `reference-image-edit` save on an 8K profile, keyed by provider, model and operation. Every other job keeps G13's standard profile. The catalog and the pinned [model page](https://docs.poyo.ai/api-manual/image-series/kling-4-0-image.md) (SHA-256 `a6728387ab8f2a4f2d4350c2014af0cd7522348d6ff356049c93a71164901b86`) document "8K is 8192x8192 at 1:1" and "PNG output.". PNG therefore rises to 67,108,864 px, and a complete PNG up to 83,886,080 px is held as unsupported. JPEG and WebP keep 20 MP. The encoded bound is 257 MiB (269,484,032 bytes), a stored 8-bit RGBA PNG at 8192². The transfer allows 241 s, which keeps the floor of 32 MiB in 30 s. The profile is model-aware because one row's documented maximum would otherwise raise every job's limits, and a single save's peak rises about 3× at 8K.

The browser reads a saved image without its job, so `mediaLimits.image` is 257 MiB. The tab's read cap is 594 MiB, two 8K images and one standard image, and downloads pin at most 337 MiB. An image download reserves its saved size, so a held standard download never blocks an 8K one. Video downloads reserve their kind's limit until the response declares its length.

`budget.test.ts` re-recorded every scenario in CI run 46455669213 (on the branch's pre-rebase head; the measured code differs from the merged code only in `verifySeconds`, 30 → 13 s) with Bun 1.4.5, one run per runner, and its figures replace G13's. Each ceiling is 1.5 × the worse runner, rounded up to 32 MiB.

| Scenario | Linux arm64 (MiB) | macOS arm64 (MiB) | Ceiling (MiB) |
| --- | --- | --- | --- |
| One 16 MP save at the old bound | 160 | 93 | 256 |
| 20 MP stored RGBA PNG | 270 | 182 | 416 |
| 20 MP q100 4:4:4 JPEG | 225 | 127 | 352 |
| 20 MP lossless RGBA WebP | 421 | 412 | 640 |
| 20 MP 16-bit RGB PNG | 142 | 72 | 224 |
| 25 MP JPEG held as unsupported | 125 | 72 | 192 |
| Two WebP saves | 501 | 503 | 768 |
| 8192² stored RGBA PNG at 257 MiB | 685 | 614 | 1,056 |
| 8192² 16-bit RGB PNG | 280 | 198 | 448 |
| 8192² Adam7 16-bit RGBA PNG | 725 | 662 | 1,088 |
| 10240×8192 PNG held as unsupported | 456 | 374 | 704 |
| Two 8K PNG saves | 967 | 870 | 1,472 |
| Four reads of a 257 MiB file | 1,376 | 962 | 2,080 |
| Combined worst case | 1,637 | 1,509 | 2,464 |
| Combined, 16-bit PNG in the Adam7 file's place | 1,376 | 1,336 | 2,080 |

The combined worst case runs two 8K transfers and one verification (a stored PNG and an Adam7 PNG), two held 257 MiB reads and one D7 cleanup at once, after two finished reads. Its ceiling, 2,464 MiB, is under the 3,072 MiB line, an 8 GB machine with room for a browser, past which 67 MP would not be workable. Adam7 crossed no line on its own: its single save stayed within its ceiling, and both combined scenarios cleared the line. Siluet therefore saves an interlaced 8K PNG and applies no interlace hold.

The 8K profile's libvips timeout, `verifySeconds`, is 13 s: three times the slowest 8K verification recorded, 4,233 ms, rounded up to whole seconds. That was the Adam7 file's verification during `combined` on macOS. The slowest scenario took 6,975 ms in all, under the harness's 55 s and the test's 60 s. `budget.test.ts` derives the ceilings, `verifySeconds` and the time check again from [`budget-figures.json`](../src/lib/server/services/gallery/budget-figures.json).

No documented image value is now over every Gallery profile, so the image envelope is gone. 8K is covered at `1:1` and offered at every other size and at `auto` with Review's statement, where its output size stays unknown ([question 11](SPEC-catalog-engine.md#open-questions)). In the built app, Chromium and Firefox show and download the 8K PNG unchanged. Chromium's largest process peaked at 2,105 MiB (VmHWM) with three 8K tiles on Gallery.

### Still WebP and per-model output formats

Decided on 2026-11-22 under the owner's delegation; lands at the start of the catalog engine. Fifteen image models in the pinned Poyo.ai catalog offer WebP. Gallery will verify still WebP, lossy and lossless, with the same full decode, warnings and size limits, keep the delivered bytes and serve `image/webp`. Animated WebP and GIF fail closed until a multi-frame Save contract exists; Review either does not offer them or marks the model unsavable. Each model's output format option comes from its own schema: only its values, sent verbatim (`jpg` stays `jpg`), defaulting to the schema default, with the expected type shown in Review. ToAPIs descriptors record their formats the same way. A model without the option may return its default, and Save fails closed with a clear Jobs message for anything outside the supported set. Results held as unsupported before this release stay held, since every released row requested PNG or JPEG output.

## D6 · Verify downloaded video structure in TypeScript

Video Save keeps the provider's original bytes. The download must be identity-encoded, match any declared length and stay within 64 MiB. Siluet sniffs the container. For MP4 it walks the top-level boxes from file headers, buffers only `ftyp`, `moov` (at most 4 MiB) and the first 128 bytes of one C2PA box, and checks `mdat` spans against the file size. The top level may also hold one C2PA manifest box after `ftyp` and before `moov` and every `mdat`. It is a `uuid` box with extended type `d8fec3d6-1b0e-483c-9297-5828877ec481`, version 0, flags 0, purpose `manifest` and a zero Merkle offset. Its payload is exactly one JUMBF superbox (`jumb`) led by a `jumd` with the C2PA manifest-store type, the label `c2pa` and toggles 3: requestable and labelled, with no ID, hash or private box. The box is at most 1 MiB and the `jumb` fills it exactly. C2PA allows padding after the store, and version 2.5 still requires the box after `ftyp` but also allows it directly adjacent to `moov`, including immediately after it ([C2PA 2.5 §A.5.2](https://spec.c2pa.org/specifications/specifications/2.5/specs/C2PA_Specification.html#_box_containing_the_manifest)). Siluet refuses the padding, any placement other than after `ftyp` and before `moov` and `mdat`, and a second box. The accepted H3 Max box sits after `ftyp` and immediately before `moov`. Siluet does not validate, strip or display the manifest, so saved and downloaded clips keep the provider's content credentials. The two manifests inspected for this rule (2026-11-24) hold an AI-generation credential, signing details and provider-side identifiers, with no creator personal data. Later provider metadata stays opaque and travels with downloads. Any other `uuid` box fails closed. [C2PA 2.2 §A.5.1.1, §A.5.1.2 and §A.5.3](https://spec.c2pa.org/specifications/specifications/2.2/specs/C2PA_Specification.html#_embedding_manifests_into_bmff_based_assets) · [§11.1.4.2](https://spec.c2pa.org/specifications/specifications/2.2/specs/C2PA_Specification.html#_manifest_store). It requires one self-contained `moov` with one `avc1` video track and at most one `mp4a` track. Every sample lies inside `mdat` with no overlap. For each track the `stts` decode duration equals `mdhd`, with one muxer-compatibility exception. A plain AAC-LC track, whose `esds` has `extensionFlag` 0 and either no backward-compatible sync extension or one declaring SBR absent followed only by zero padding (ISO/IEC 14496-3 §1.6.2.1), with 1,024-sample frames and zero composition offsets may declare `mdhd` as the `stts` total less one access unit. Its single edit must start exactly one access unit (1,024 samples at the `esds` rate) into the media, which is the first sample's whole delta, and end at the decode end within one movie tick. ISO/IEC 14496-12:2015 gives both `mdhd` and the `stts` total as the media length before edits (§8.4.2.3, §8.6.1.2.1), so video keeps strict equality. `ctts` offsets and the edit list (at most one leading empty edit and one rate-1 edit) stay within the track's composition timeline, each in its own timescale, and the edit selects at least one sample. The presented duration is > 0 and at most the job's Save limit plus 1 s, Gallery's local allowance for container rounding. The Save limit is the documented maximum output of the job's exact operation or, for a source-following operation, an uncontradicted upstream cap of 60 s or less, marked unverified on this route. Queue stores it with the job ([per-mode limits](SPEC-video-save-limits.md)). An operation without one of 60 s or less is Review-only. A job queued before any limit existed, with no recognised operation, keeps ≤ 12 s with no allowance, 720 video and 580 audio samples. Otherwise sample tables are bounded at 60 video frames per second and at the declared AAC frame length at 48 kHz for that duration, plus 17 priming frames. `mvhd` equals the longest presented track within rounding. Every SPS in `avcC` (at least one SPS and one PPS) is Baseline, Main or High, 4:2:0 and 8-bit, with a cropped size equal to the sample entry, within the applicable edge and area limits below. `esds` declares AAC-LC (object type 0x40, audio object type 2) with a sample rate > 0 and ≤ 48 kHz and one or two channels. These checks cover the declared configuration; the browser validates samples when it plays. A truncated download counts as a failed download. Fragmented, encrypted, externally referenced or over-limit files fail closed, as does an HDR transfer declared in `colr` or in an SPS's VUI. WebM and Matroska are recognised by their EBML header and refused with their own message. Gallery explains when the browser cannot play a clip and keeps Download. Video saves run one at a time in the single runtime. Startup removes leftover scratch. On 2026-11-26 the owner asked for every provider output size ([D5](#d5--verify-gallery-images-before-saving)). G14 raises the dimension and frame-rate bounds and the download, `moov` and browser read budgets to fit each operation's documented maximum, with budgets measured to fit. An undocumented maximum keeps the current cap. The other bounds stay; the answer was about size, so durations are unchanged. Larger dimensions, frame rates and sizes within `avc1`/`mp4a` SDR are verified from fixtures; a new codec, profile, bit depth or HDR needs a suitable real sample.

[G14a](SPEC-catalog-engine.md#g14a--h3-max-widescreen-text-video) allows exactly 2,200 × 942 when the saved job has a valid `poyo-video-v1` contract for Poyo.ai `h3-max` text-to-video with the signed `h3-max-1080p-21x9-v1` allowance. Save checks the contract key against the stored job. The ordinary edge bound is 1,920 px, and the 2,073,600 px area bound still applies. The qualified cell keeps the 15 s Save limit with 1 s rounding allowance, 60 fps sample bound, 64 MiB transfer and per-video read limits, 4 MiB `moov` budget and 594 MiB per-tab read cap.

The G14a transfer fixture is 67,108,864 bytes with an 8,957-byte `moov`. It contains 15 s of H.264 Constrained Baseline level 4.0 at 24 fps and 48 kHz mono AAC-LC. The video is limited-range 8-bit 4:2:0 with a BT.709 matrix and unspecified transfer and primaries. A trailing MP4 `free` box fills the transfer budget. `scripts/gallery/measure-video-save.ts` measures the streamed transfer and structure check in a fresh Bun process and enforces a 128 MiB peak RSS ceiling on Linux x64, Linux arm64 and macOS arm64. On `186f79eaff892ec978514753535c181a63ecdc3c` with Bun 1.4.5, the same fixture peaked at 70,082,560 bytes (67 MiB rounded up) on Linux arm64 and 31,015,936 bytes (30 MiB rounded up) on macOS arm64. The ceiling is 1.5 times the higher peak rounded up to a multiple of 32 MiB. [Linux arm64 measurement](https://github.com/edbfi/siluet/actions/runs/47816653188/job/146620438825) · [macOS arm64 measurement](https://github.com/edbfi/siluet/actions/runs/47816653188/job/146620438784)

[G14b](SPEC-catalog-engine.md#g14b--seedance-2-1080p-text-video-at-43-and-34) qualifies two exact area exceptions for Poyo.ai Seedance 2 text-to-video. A 15-second claim must carry the issued row digest and the matching signed orientation. The 4:3 allowance admits 1,664 × 1,248 and the 3:4 allowance admits 1,248 × 1,664. The ordinary area limit is 2,073,600 pixels. Both exceptions keep the 64 MiB transfer and read limits, 4 MiB `moov` limit, and existing codec and sample checks.

On 2026-12-07, Bun 1.4.5 verified each 15-second fixture in a fresh process. Both are 67,108,864 bytes with an 8,956-byte `moov`, 360 AVC Constrained Baseline level 4.0 samples at 24 fps and 705 mono AAC-LC samples at 48 kHz. Video is limited-range 8-bit 4:2:0 with a BT.709 matrix and unspecified transfer and primaries. Both runner logs report qualification digest `66a0ba450fd29c0ba459b4060ae9bfb44717d5c567ba1a81eefe1a355fe05c14`. The higher peak was 69 MiB. Scaling by 1.5 and rounding up to a multiple of 32 MiB gives an independent Seedance ceiling of 128 MiB. The two measured revisions use identical fixtures, transfer code and verification code. [Linux arm64, head `8ef82fb`](https://github.com/edbfi/siluet/actions/runs/47866421080/job/146793831578) · [macOS arm64, head `e37f669`](https://github.com/edbfi/siluet/actions/runs/47861216483/job/146775612695)

| Orientation | Padded fixture SHA-256 | Linux arm64 peak | macOS arm64 peak |
| --- | --- | ---: | ---: |
| 4:3 | `9b48d5bcb8884df9e9510d75b173b94696ef26b082bff4ff8046ca391818edfb` | 69 MiB | 34 MiB |
| 3:4 | `310ba122f8574276d51cc3093c42457a4bf585b2bc7142111b4e40277e55b207` | 67 MiB | 33 MiB |

Gallery compares an opened clip’s size, device, inode and change time with its saved record. When the size matches but the file identity has changed, opening the clip, loading its Gallery entry or starting Siluet verifies the bytes against the saved SHA-256 digest. A match refreshes the cached identity. A content mismatch makes the clip unavailable. A media HEAD request reads metadata only and returns 404 for a changed identity until one of those checks succeeds.

## D7 · Prepare local images in process

Sharp (D5) decodes and orients JPEGs in the server: no helper outlives Siluet and no jpegtran ships. As with D5, a decoder crash stops the server and in-flight dispatches resume as uncertain. One slot, the pixel limits and a disabled cache bound memory. A JPEG needs at most the 16 MiB body, its metadata-free copy, the encoder output and the rewrapped copy (each ≤ 30,000,000 bytes), two transient raw decodes (≤ 48 MB each at 16 MP), libvips' own buffer during a 90° or 270° rotation and a packed verification grid of at most 3 MB. A PNG needs at most the body, a copy of its image data, the cleaned copy and one 64 MB transient buffer at a time: the inflated rows, then the raw decode, at 8 MP and 16-bit RGBA. The cleaners read the body through views and hand an exact-sized copy to staging without copying it again. Rotated JPEGs are re-encoded at quality 95 with disclosure, because lossless DCT rotation declines common phone dimensions, rotated phone PNGs exceed Poyo's 10,000,000 bytes, and no provider documents EXIF orientation. A re-encoded copy may exceed its source and stays within 30,000,000 bytes, ToAPIs' file limit. Verification compares the final bytes with the ICC-ignored source on a grid of at most 1 MP: luma PSNR ≥ 40 dB, 99.9th-percentile luma error ≤ 48 and RGB PSNR ≥ 32 dB. Retires W-04 for images.

## D8 · Linux and macOS only

The server runs on Linux and macOS; the owner uses any browser. The launcher, server startup and `owner:recover` refuse any other `process.platform` with "Siluet runs on Linux and macOS only." before native bindings load or the data directory is touched; private-directory preparation also refuses, before any `mkdir`. The guard checks the OS only. Native dependencies (sharp, Turso) decide architecture and libc, and CI tests glibc Linux x64 and ARM64 and Apple Silicon macOS. No Windows code, CI or docs, and no replacement helpers.

Amended on 2026-12-08: one macOS job, `macOS (darwin)`, tests the darwin server, the built server and WebKit; Chromium and Firefox run on Linux only. It runs on every push to `main`, including the release commit, and in the weekly and manual runs, with its memory budgets. On a PR into `main` it is skipped only when every file that the merge commit or the PR's own commits change is on a short skip list: prose in `docs/`, plans, pricing data and tooling, design mockups, catalog tooling and generated catalog data. A file the budget harnesses load runs macOS and its budgets even when it is on that list, as do dependencies and CI. The `run-macos` label runs both, but applying it starts nothing: use **Re-run all jobs** or push. When GitHub never assigns the job a runner, CI re-runs it and `ci-ok` once on its own, only after a first attempt in which every other job passed or skipped apart from `ci-ok`.

## D9 · Save automatically

Every completed result is downloaded into the private Gallery in the data folder. A job's first transition into `completed`, with no hold and no Gallery item, records a durable intent to save. A background worker carries it out from the delivery that the completing status read observed. It adds a status read only for an explicit Retry or to recover work interrupted by a restart or upgrade. It never submits. Signed result links stay in memory and are never persisted or logged. A download that fails or ends incomplete is tried up to three times in all, then Jobs offers Retry download. A completing read without a usable link shows Download failed at once. A save a crash interrupted counts one try; a clean shutdown releases its claims and never counts. Remove records a `removed` hold; only an explicit Download again clears it. Items removed before this version left no record and may download once more after the upgrade, as may a clip refused before it. Installations that upgrade also download completed, unsaved jobs while their links work. Upgrading to the version that accepts C2PA boxes and AAC priming re-arms each completed, unsaved video held outside the profile once. A result the provider reported as not a video stays held, or is held again after one status read once its reads resume. The re-arm costs one status read and no generation, and a clip that is still refused is held again. Upgrading to per-mode Save limits re-arms each completed, unsaved video held outside the profile once, if its operation now has a limit. A result the provider reported as not a video stays held, or is held again after one status read once its reads resume.

Amended on 2026-11-30 by the orchestrator under the owner's delegation. The orchestrator settled the shutdown behavior on 2026-12-01. Reason: G13b raises a single save's peak about 3×, and a crash during a save would repeat on every boot with no UI lever. A clean stop waits for a verification already running, up to 13 s at 8K, so a service manager with a shorter stop grace (Docker's default 10 s) can leave that save's claim to count one try; `saveTryLimit` and Retry bound it.

## D10 · Cleaning is a standing opt-out

Siluet cleans every attached file automatically (owner decision 2026-11-22). The owner can turn this off in Settings or during setup. The choice is a revisioned setting that Review binds like spending consent. It is never a fallback. A preparation failure blocks Queue, and a declined file is never sent. An original image must meet its [qualified still SDR profile](SPEC-provider-media-cleanup.md#supported-media) and pass a bounded full decode. A change retires staged copies and unconsumed file Reviews. Claimed jobs keep what they reviewed.

The [Bria still WebP slice](SPEC-catalog-engine.md#local-webp-on-poyoai-bria-rmbg-30), proposed on 2026-12-07 and approved for implementation by the council, applies the same standing setting and first-claim rules to one exact operation. Both cleaning settings passed D2 fixture qualification. Hosted Linux and macOS runs verified the preparation and memory limits of the [still WebP profile](SPEC-provider-media-cleanup.md#still-webp-preparation).

`@woss/exiftool` was considered for cleaning on 2026-11-22 and not adopted. It edits tags rather than sanitizing: its JPEG writer copies everything after the first scan verbatim, so hidden trailing bytes, fill runs and unused tables pass through. Siluet's cleaner keeps an allowlist and walks the entropy data. The package was also young and had no MP4 support. ExifTool remains the test-only oracle.

## D11 · v0.1.0 waits for full D2 coverage

Approved by the owner on 2026-11-24 as a scoped preview and revised by the owner on 2026-11-26: the first release, v0.1.0, ships the complete feature set, so it waits for D2 coverage of a dated baseline under the [coverage acceptance](SPEC.md#d2-coverage-acceptance). GitHub generates the change list from the merged pull requests; there is no CHANGELOG file. Release preparation adds short hand-written notes that also name each listed gap and the provider-unsupported pairs. `package.json` on `main` already reads `0.1.0`; it becomes the release only when tagged. The GitHub release is titled `v0.1.0` and its tag is `0.1.0`, the owner's convention (2026-11-25). The orchestrator prepares the release and the owner tags it. v1.0 still means D2 is complete for a dated baseline under the coverage acceptance, or the owner approves a scope change (owner delegated 2026-11-24; council recommendation). v0.1.0 now needs that coverage too.

Tag only when every gate holds:

- `catalog:coverage` reports a tag-blocking count of zero, unless the owner approves a scope change for each remainder. It counts operations, not options ([spec](SPEC-catalog-engine.md#coverage-and-the-tag)): each Blocking operation, each input class that an operation able to queue documents before its family qualifies it, each required local-file kind not yet qualified, each operation able to queue that leaves out a documented value, each operation able to queue that documents output Gallery cannot save yet, and each provider-unsupported item without evidence or unknown item without its open question. A listed gap never blocks: an image operation whose docs don't state its output count, a dated ToAPIs image page review that found no status route or a fact that a recorded paid check could not settle, or one value left out because no bound is documented. A D4 exception does not stop a row from counting ([D4](#d4--optional-filtering-on-media-requests), owner 2026-11-26).
- The follow-ups recorded with browser-key sessions ([#71](https://github.com/edbfi/siluet/pull/71)) are done, as listed in the [tasks](../tasks/todo.md#v010-the-complete-feature-set), with the Image Studio Firefox flake.
- After the main feature set, a thorough cleanup removes the Impeccable and workflow-skill artifacts and files the repository no longer needs; the owner made it a tag gate on 2026-11-26. The owner confirms its scope, which includes the skills `AGENTS.md` installs, `skills-lock.json`, and keeping or removing license notices with the files they cover.
- A cross-cutting security review of the release candidate is recorded here as one short entry with the reviewed SHA, scope, date, findings and their dispositions. Every blocker is resolved or explicitly accepted by the owner, and later changes in its scope get a fresh review.
- On the commit to tag, the local checks and hosted `ci-ok` pass, and the README covers what a creator must know.
- On the commit to tag, `scripts/pricing/freshness.ts --fail-within-days 14` passes for the published and bundled Poyo.ai and ToAPIs feeds, so each has more than 14 days left (the weekly backstop's threshold; that job checks only the published feeds), and the feeds price every shipped priced operation.
- On the commit to tag, verify the SHA-256 of both [release clips](#release-clips) and run them through `verifyVideoFile` with their text-to-video Save limits. The CI fixtures based on the November clip structures must also pass while their refusals hold. A new video family's Save is verified from fixtures when its output fits the D6 profile, raised caps included. A structure outside it stays refused until a suitable real sample qualifies it; a new sample takes a paid check under D2's [standing approval](#docs-first). The notes say which families have real-clip evidence.

Safari: on 2026-11-26 the owner accepted an agent-browser check of the browser-key journey in place of real Safari. It passed on `23efde9` in Chrome (agent-browser's Firefox engine would not start on that host): claim, resume after reload and restart, nothing reaching another local port, sign-out and sign-in. Video playback was not exercised. Safari stays untested beyond Playwright WebKit, and the release notes say so. The [plan](../tasks/plan.md) holds the release order.

### Release clips

On 2026-12-07 the owner accepted the two provider-generated replacements from 2026-12-06 for D11 because the November originals were missing. Keep these MP4s outside Git.

| December 6 text-to-video request | Credits | SHA-256 of the provider bytes | Save limit |
| --- | ---: | --- | --- |
| Poyo.ai H3 Max, 5 s at 480p, 16:9 | 50 reported | `fb0d23bbd23ae66cd72331e378cd37e4b08fb9985296a29b84e2e039a095fe6a` | 15 s |
| ToAPIs Seedance 2.5, 4 s at 480p, adaptive | 77.66 settled | `c0124c62f0f8b427b828de53cb172ffcf12975193f6e4ecdcf8dd6bfb7c353dc` | 30 s |

### Security review 2026-11-25

A three-seat council (Claude Opus, GPT Sol, Gemini 4 Neon) reviewed main at `c3eba10` and #62 against the security-and-hardening checklist. Scope: loopback binding and Host/Origin checks, CSRF, sessions, password, TOTP and host recovery, secrets at rest and file modes, redaction, SSRF and redirects, uploads and scratch quotas, media parsers, Gallery serving, dependency audit, CI permissions and privacy. All three found those sound and raised no blocker except the session cookie below.

Fixed in the security hardening PR:

- Every response from the server hook sends `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` and a CSP with `frame-ancestors 'none'`. Pages use SvelteKit's nonce CSP; `vite.config.ts` justifies each relaxation. `no-referrer` was tried and dropped: browsers then send `Origin: null` on form posts, which the Origin check refuses. SvelteKit's own cross-site form refusal and the Bun adapter's `/_app` assets are served before the hook.
- Saved and staged media send `Cross-Origin-Resource-Policy: same-origin`, `X-Frame-Options: DENY` and a sandboxed, script-free CSP. A video keeps its origin (`sandbox allow-same-origin`) so the browser's own player can fetch its ranges.
- The launcher, server and `owner:recover` set umask 0077, and opening storage tightens `studio.db*` to 0600. Public assets refuse `owner-recovery.sqlite*` and `*.key`.
- Startup and recovery refuse a data directory below a folder that another user owns or can write without the sticky bit, and name that folder, with a `chmod g-w,o-w` fix when it is the user's own. Group write is allowed for the user's private group (Debian, Fedora): the folder is this non-root user's and in the process group, and `/etc/group` and `/etc/passwd` show the group is their own account's primary group and theirs alone. Groups only a directory service (sss, LDAP) knows fail closed. The configured path is walked as the kernel resolves it, link targets included: every folder looked up in must be stable, every link must be root's or the owner's, and a lookup stops after 40 links. The studio then uses only the path the walk reached. The check reads POSIX mode bits and ownership; ACL grants, as on macOS volumes, are outside it.
- libvips' cache is off for the whole process (Gallery verification and media cleanup each turn it off, whichever loads first), and Gallery image verification decodes every image once under a 5 s timeout. sharp enforces it in `toBuffer` only, so an image outside the Gallery profile decodes to one byte a pixel there instead of through `stats()`.
- MP4 edit durations add as BigInt, and the provider key opens with `O_NONBLOCK`.

Fixed before v0.1.0 in [#71](https://github.com/edbfi/siluet/pull/71) with a browser key ([D1](#browser-credential)); the upgrade revokes every session and proof; a cross-port test passes.

Follow-up: refusing non-443 ports on result downloads (Gemini) was declined for now. Downloads already pin a vetted public address with TLS and no credentials, and no evidence shows which ports provider CDNs use. Revisit once real result URLs are observed.

## D12 · Never pin or ignore a version to defer an upgrade

Owner correction on 2026-11-22. Leave the Dependabot PR open, failing if necessary, until the ecosystem supports it, as in the owner's other repositories. An open PR keeps the pending upgrade visible, where an ignore rule hides it. The closed TypeScript 7 PR ([#3](https://github.com/edbfi/siluet/pull/3)) stays closed until the owner reopens it (owner, 2026-11-24).

## Provider privacy notices

**Owner decision, 2026-12-06.** The README links to each API provider’s terms of service and privacy policy. It is the single place for general provider privacy guidance across Image Studio, Video Studio, Review, Jobs and Settings. This supersedes earlier specifications for provider access, retention and sharing notices and checkboxes accepting provider privacy terms. This applies to the single-file, ordered-file, public-URL and multi-reference Seedream specs, Seedance keyframes and video edits, Z Image, live image batches, first saved video, the media catalog, and the catalog engine’s derived image and video Review wording, including exact-text checks. Apply the same rule to upcoming operations.

Review identifies the selected provider, model, inputs and price. Keep applicable pricing consent, including ToAPIs upload and fallback pricing, D4 acknowledgements, and frame and Save acceptances. Show operational facts such as a file upload with no subsequent edit, redacted request previews, the preparation applied to an attachment and retry actions. Keep redaction, input validation, local file preparation, signed Review binding and replay protections. A claimed request still replays its original job, while an unused Review whose signed wording changed requires a fresh Review.

Provider policy pages and README edits are outside the signed request. Changing README wording alone does not invalidate a Review. Changing signed request wording in the application does. On both providers, check URL and file inputs in Image and Video Studio, Review, Jobs and Settings for recurring provider policy notices and privacy-acceptance controls. Confirm the README exposes the four direct links. Exercise an unused signed Review from before the wording change and a previously claimed job for representative URL and file requests. The first requires fresh Review before transfer and the second returns its original job ID. Upload limits, asset-review timing, result-expiry status, tracking stop reasons and local cleaning controls remain actionable.

## Diagnostics

**Owner decisions, 2026-12-08,** for [diagnostics](SPEC-diagnostics.md) only; Jobs is unchanged.

- **Prompt in the report.** Optional and off by default. Siluet stores no prompt, so the report dialog's **Add prompt** disclosure takes text the creator pastes, keeps it in the browser and appends it, redacted, to the copied and downloaded text only.
- **Provider messages.** Kept, labeled as provider text, after allowlist extraction and redaction, within a bounded excerpt. This narrows the "no provider error detail in diagnostics" rule of [G8d](SPEC-catalog-engine.md#local-reference-images-on-poyoai-h3-max-g8d), [Image Studio](SPEC-image-studio.md) and the [first saved image](SPEC-first-saved-image.md). Messages from a call whose free text Siluet no longer holds are withheld.

**Delegated by the owner to the council, answered unanimously on 2026-12-08:**

- **Retention.** 30 days, within 16 MiB for `diagnostics.db`, `-wal` and `-shm` combined. "Clear diagnostics" lives only in Settings › Diagnostics; signing out keeps the events. Reopen if Siluet becomes multi-user, if unredacted content is ever stored, or if measured events average over 2 KiB (then raise the cap).
- **Placement.** Settings › Diagnostics, with no rail entry. Each failed or uncertain upload and job in Jobs links to it, filtered to that job with the report open, and so does a "writes paused" state. Reopen if diagnostics becomes a live monitoring view.
