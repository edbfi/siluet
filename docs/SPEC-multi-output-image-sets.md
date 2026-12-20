# Multi-output image sets

**Approved for implementation after three council rounds (2026-12-08); round-3 findings adopted as recommended.** [Roadmap](SPEC.md) · [Catalog engine](SPEC-catalog-engine.md#coverage-and-the-tag) · [Kling ordered image set](SPEC-kling-ordered-image-set.md) · [D5](decisions.md#d5--verify-gallery-images-before-saving) · [D9](decisions.md#d9--save-automatically) · [D11](decisions.md#d11--v010-waits-for-full-d2-coverage)

The creator asks one image request for N images, follows it in Jobs, and reopens every saved image by position after restarting Siluet. This spec turns the [two-panel Kling series](SPEC-kling-ordered-image-set.md) into a general ordered set of 2–15 members. It then opens the `n` counts and the ToAPIs Seedream sequential sets that the Phase 3 family "multi-output and image sets" holds. Unless this spec changes it, keep everything the Kling spec established: the claim, replay, attempt-unique member files, the fenced manifest commit, startup reconciliation, private reads and whole-set Remove.

**Superseded in the Kling spec.** In [Result and Gallery](SPEC-kling-ordered-image-set.md#result-and-gallery): "A partial … result cannot publish" (extra and non-image results still cannot); "The next eligible retry starts a whole attempt from position 1"; and "Before returning either panel, verify the size and SHA-256 of both files". In [Acceptance](SPEC-kling-ordered-image-set.md#acceptance) item 2, "zero partial reads" after a handled second-member failure now holds only before D9's last try, and "Replace panel 2 with different same-size bytes, request panel 1 first, and verify that the cover and both member routes refuse the entire set" (`image-set.test.ts:89–92, 500–501`) holds only with a warmed [read cache](#result-save-and-gallery): after a restart, a corrupt unselected member is caught on its own first serve or by the background check. In [Review and Queue](SPEC-kling-ordered-image-set.md#review-and-queue), slice S9 replaces the refusal of other sizes, counts and tiers.

## Baseline

At `2c42496`, `bun run catalog:coverage` reports a tag-blocking count of 566. Forty of those items belong to this family:

- **35 C:** Poyo.ai image operations that queue with `n` pinned to 1.
- **4 A:** ToAPIs `sequential-image-set` on `doubao-seedream-4-0`, `-4-5`, `-5-0` and `-5-0-pro`.
- **1 B:** ToAPIs image "more than one output", anchored on `doubao-seedream-4-0` text-to-image.

Poyo.ai image already qualifies the class through `klingSetKey`. A C item clears only when the operation has no other C reason. Seedream 4.5 and 5.0 Lite (four operations) keep a C for undocumented custom sizes ([question 11](SPEC-catalog-engine.md#open-questions)) after `n` opens. This family can therefore clear at most **36**.

Qualifying the ToAPIs class turns each ToAPIs `n` item from B into C. That applies to Seedream 4.0, 4.5 and 5.0 text and edit, Flare and Sunburst official 2.6 text and edit, and H3 Image text and edit: 12 operations. T2 covers the six H3 and Official operations; the six Seedream operations stay C until T3 pins their `n` to 1 (see [Slices](#slices)). *Note (2026-12-10):* ToAPIs `kling-image-4.0` opened `n` to 1–9 on 2026-12-09, so T2 turns its text and edit from B into C too: 14 operations. The count-defaults change offered both on 2026-12-10 (C −2; see [Slices](#slices)).

## Evidence

The Markdown pages were read anonymously and hashed with SHA-256 on 2026-12-07 and re-read on 2026-12-08. The table uses the [2026-12-11 re-pin](catalog-engine-inventory.md#poyoai-api-manual-re-pin-2026-12-11) for FLUX 3 Klein, FLUX Dev, FLUX Schnell, Grok Imagine Image Quality, Ideogram 4.6 Edit and Kling Image 4.0. Adapter fixtures retain their 2026-12-08 hashes and line numbers. The cited domains agree with the baseline catalog (`ec73207`) and OpenAPI projection (2026-11-26) except where stated.

| Poyo.ai rows (`image-series/<page>.md`) | `n` domain and source | Billing for N | Page SHA-256 |
| --- | --- | --- | --- |
| `flux-3-klein`, `-edit` | 1–4, default 1 (`flux-3-klein.md:53`) | Per image: `n * resolution_credits`, collected as the shipped `per-image-by-resolution` kind, not a reviewed form | `687add0f05de4fb6…` |
| `flux-dev`; `flux-schnell` | Integer, default 1, **no maximum** in the page, catalog or OpenAPI (`flux-dev.md:165–169`, `flux-schnell.md:137–141`) | `output_megapixels * number_of_images * rate` (4 and 0.48). The presets' pixel sizes are undocumented, so their price is unknown; the catalog's explicit `WIDTHxHEIGHT` sizes fix it | `8aab4a8d0b590ce1…`; `066f52f02e91330e…` |
| `gpt-4o-image`, `-edit` | enum 1–4 (`gpt-4o-image.md:143–151`) | Catalog: fixed 4 per request. Model page: "per generation". **Unit for N undocumented.** | `f41d964d20faf8aa…` |
| `gpt-image-1.5`, `-edit` | enum 1–4 (`gpt-image-1.5.md:148–156`) | Fixed 2 per request, "per generation". **Unit for N undocumented.** | `b396f8d1194fe514…` |
| `grok-imagine-image-2.0` | 1–4 (`grok-imagine-image-2-0.md:18, 153`) | Per image: `number_of_images * price_table + reference_image_count * input_image_credits` | `edf706d7bc0b2d96…` |
| `grok-imagine-image-quality` | Minimum 1, **no maximum** (`grok-imagine-image-quality.md:152–156`) | Per image: `number_of_images * resolution_credits + refs * 2` | `039c8c297eefe6ae…` |
| `ideogram-v4.5`, `-edit` | 1–8 (`ideogram-v4-5.md:29`) | Per image: `n * quality_credits` | `c803eb83ee8a713c…` |
| `ideogram-v4.6`; `-edit` | 1–8. `files` has one entry per image (`ideogram-v4-6.md:37, 61`; `ideogram-v4-6-edit.md:60, 74`). | Per image. The catalog's `n` text on both: "undelivered images are refunded"; the edit adds "never above the quote". | `d75ca432044607b6…`; `486e5ffadcdac0b4…` |
| `kling-4.0-image` | 1–9 independent; 2–10, default 4, with `enable_sequential` (`kling-4-0-image.md:53–54`). PNG, in order (`:66`). | Per image: `n * resolution_credits + reference_credits * refs`. The series rate is published for 2K only, without references (`pricing/v1/poyo.json`). | `7231163a89a4e449…` |
| `kling-o1-image-edit`; `kling-o3-image`, `-edit` | 1–9 (`kling-o1.md:29`; `image-series/kling-o3.md:30`) | **Disputed.** The catalog formula is per request, while the `n` text says billing "is based on … `n`" and the model pages say "per image". | `6dee9793a6cc4f79…`; `9fed0be8093b0e57…` |
| `seedream-4`, `-edit` | 1–15, and `image_urls` + `n` ≤ 15 (`seedream-4.md:25–26`) | **Disputed.** The catalog charges 5 per request and the model page says "per generation". The `n` text says credits are "pre-deducted based on this count and partially refunded" (`:189–191`). | `3e66311d1477884b…` |
| `seedream-4.5`, `-edit` | 1–6 (`seedream-4-5.md:314–317`); the catalog says 1–15 (question 8) | **Disputed**, as for Seedream 4 | `2d7089c624a17ee2…` |
| `seedream-5.0-lite`, `-edit` | 1–15 (`seedream-5-0-lite.md:317–320`); up to 10 references (`:7`), no combined rule | **Disputed**, as for Seedream 4 | `0e7e132ef2785b6b…` |
| `wan-2.7-image`, `-pro` | 1–4 (`wan-2-7-image.md:32`) | **Disputed.** The schema says "charged by image count" (`:293–294`). The catalog charges per request, and the model page says "per generation". | `a6af3a403fd6186b…`; `5b0b6af0da8c7af9…` |

Model pages (`poyo.ai/models/<slug>/llms.txt`) are the source of the "per image" and "per generation" wording above. Each one also says "Failed tasks are not charged". **Results.** `data.files[]` carries `file_url` and `file_type` (`task-management/status.md:50–79`, `26a5e20eb2ab053d…`), and generated files stay accessible for 3 days (`:653`). Only Kling's series documents that the order means something.

| ToAPIs rows (`images/<page>/generation.md`) | Evidence | Page SHA-256 |
| --- | --- | --- |
| `doubao-seedream-4-0`, `-4-5`, `-5-0`, `-5-0-lite` | `n` is 1–15. "Passing `n > 1` alone does not automatically enable sequential mode." Several images need `metadata.sequential_image_generation: "auto"` (default `"disabled"`) and `metadata.sequential_image_generation_options.max_images` 1–15, "and match `n` if specified"; references plus outputs must be ≤ 15 (`seedream-4.0.md:86–92, 159–188`; the same text at `4.5:86–92, 156–185` and `5.0:88–94, 176–205`). Both fields are Doubao-specific. `max_images` is a maximum. Results are in `result.data[].url`, and `expires_at` falls 30 days after completion (`4.0:244–262`). | `274d1130d3d3ed74…`, `3cc845419fef5d51…`, `5778d12d9702e073…` |
| `doubao-seedream-5-0-pro` | "supports `1` or omitted only (sequential multi-image generation is not supported)" (`seedream-5.0-pro.md:88`, again at `:174`). **Provider unsupported** for `sequential-image-set`. | `9cdcd224fba110fe…` |
| `minimax-h3-image` | Top-level `n` 1–10. "The actual number of successful images may be lower than requested" (`minimax-h3-image/generation.md:37`). Each `result.data[]` item's `image_index` is "the zero-based index of the original request"; failures arrive in `result.failed_images` with `image_index` and `error` (`:165–166`). Charges follow tokens, "not … request `n`" (`:168`). | `9b34e37d3f5e020b…` |
| `gpt-image-2.6-{flare,sunburst}-official` | Top-level `n`, "Generates 1 to 4 images per request" (`gpt-image-2.6-official.md:95`); the existing descriptor pins this page. 2–4 is the pending tail. | `bf3d28e00da37cab…` |
| Status | `result.data[]` is an array of `url`; `expires_at` (`tasks/image-status.md:359`). Billing per task (`:387–407`), with `charge_type` `per_request` or `per_token` (`:422`). | `d24f21751cbc8029…` |

## Request and composer

- **One control.** Add **Images**, an Ark UI number input with up and down buttons over the operation's offered domain. It starts at 1, or at the documented minimum where 1 is not allowed: 2 on the Kling series (Kling documents a default of 4) and on the ToAPIs Seedream sets ([G16](SPEC-catalog-engine.md#largest-output-by-default-g16), [open question 2](#open-questions); implemented 2026-12-10). Review repeats the value. Refuse values outside the domain on the server before provider contact.
- **One image stays one image.** Images = 1 keeps today's single-image Save contract and Gallery tile. `ordered-image-set` applies to N ≥ 2, with at most N delivered.
- **Combined rules.** Add these as reviewed rules with negative fixtures:
  - On Poyo.ai Seedream 4, `n` ≤ 15 − `len(image_urls)`. Poyo.ai states no combined rule for Seedream 4.5 or 5.0 Lite. A fixture at 10 references and `n` = 15 on 5.0 Lite covers both a confirmed rejection and a short delivery.
  - On ToAPIs Seedream `sequential-image-set`, N is 2–15 and references 0–13, with references + N ≤ 15.
  - On Kling 4.0 text and edit, `n` = 10 belongs to `enable_sequential: true` (`kling-4-0-image.md:54`), so the independent operations offer 1–9 and the rule covers 10 through `sequential-image-set`.
- **Wire mapping.** Send each documented field verbatim, with an exact-body fixture per mapping:
  - Poyo.ai: `input.n`.
  - ToAPIs H3 Image and Official GPT Image 2.6: top-level `n` only.
  - ToAPIs Seedream `sequential-image-set`: `n` = N, `metadata.sequential_image_generation: "auto"` and `metadata.sequential_image_generation_options: {max_images: N}`. The object is a fixed mapping of the count, not a creator-facing nested-object option, so it does not touch the nested-object class.
  - ToAPIs Seedream text and edit: `n` = 1 and no sequential fields, so the default `"disabled"` applies (`seedream-4.0.md:159–161`).

  Live batches keep one image per request and refuse N > 1.

## Price and Review

**A count is a billed quantity.** A rate quotes N > 1 only when it reads `n`: a reviewed form whose formula multiplies by `n` or `number_of_images`, or the shipped `per-image-by-resolution` kind (`flux-3-klein`, `-edit`). `per-request-by-resolution` and fixed per-request rates never read `n`. Every other rate keeps quoting N = 1 and shows an unknown total for N with the reason "billing for more than one image is not documented", which leads to D1's unknown-price consent. Where the page documents settlement per delivered image, as ToAPIs `kling-image-4.0` does (`generation.md:98`), the reason is "No local estimate is available for more than one image." instead, with the same consent (2026-12-10). Disputed per-request and per-image formulas stay on that consent until authoritative evidence settles them; Siluet buys no billing probes for them.

- **References.** A `per-request-reference-table` rate quotes `n × cell + refs × perReference` (`grok-imagine-image-2.0` edit, `kling-4.0-image` edit). Today's `requestCredits` adds the references to the cell and `estimateCatalogPrice` then multiplies the sum (`derived-estimate.ts:143–147, 307`), which would overcharge them N times.
- **Kling series.** The published series rate covers 2K without references. S9 quotes unknown for references > 0 or any other tier until a reference-aware rate publishes under D1.
- **ToAPIs.** G10c quotes Seedream 4.0, 4.5 and 5.0 per request at N = 1, and `toapisQuote` ignores `n` (`derived-estimate.ts:167–196`). The estimate returns unknown with the reason above whenever `n` > 1 or `sequential_image_generation` is `"auto"`. H3 and Official GPT Image stay unknown before output, as G10c records.

This rule matters most for fixed per-request blocks such as GPT, Seedream and Wan. Without it, a 15-image Seedream 4 request would quote 5 credits. Where the documentation refunds undelivered images (Ideogram 4.6 text and edit), Review labels the total "At most C credits". Per-image rows show "N images × r". The estimate assumes N images are delivered. Jobs shows the provider-reported credits separately: Poyo.ai `credits_amount` and ToAPIs `billing`.

Review shows these items before Queue:

- the count and its order: "series, in order" for a series, otherwise "N independent images", labelled by request position where the provider reports one (H3) and by delivery order elsewhere
- each image's size selection and applicable Gallery limit
- an upper bound on the total transfer: N × the job profile's byte limit
- that the provider may deliver fewer images, with the refund statement where one is documented and "refund not documented" where none is

**Size of each image.** For two or more images and for S9, show explicit dimensions, including custom sizes. Where the provider publishes dimensions or a sizing rule for that operation and selection, use them and label any examples or reference sizes as such. Otherwise show the selected tier, fixed ratio or preset, including both tier and ratio when selected together. Describe `auto` as automatic and state what it follows only when documented for that operation.

Under [D2](decisions.md#docs-first), a missing pixel table alone never calls for a warning, guessed dimensions, extra consent or a hold. Remove the generic missing-pixel notices. If the request omits size and no default is documented for that operation, say the provider chooses the size. Keep all input requirements and explicit restrictions. An unknown total still requires price consent. Gallery verifies each delivered file against its existing [Save limits](SPEC-catalog-engine.md#gallery-size-limits).

## Result, Save and Gallery

**Delivered set.** For N ≥ 2, a finished result holds k ≤ N image entries. A Poyo.ai entry needs `file_type: "image"`; a ToAPIs entry is a `result.data[]` element. Only structural problems hold the whole result: more than N entries, a non-image entry, neither an entry nor an H3 failure, or on H3 an `image_index` that is duplicated or outside 0…N−1 across `result.data[]` and `result.failed_images`. Siluet never saves more than N images. An ordinary N = 1 job that returns several images stays held as today.

**Positions.** H3 places each image at `image_index` + 1 and records each `failed_images` entry as `failed` at its position. Every other row keeps array order as delivery order. Accept k < N on every row: the creator has paid for each delivered image. A position with neither an entry nor a failure is `undelivered`: k+1…N in delivery order, or an H3 index absent from both arrays. Requested (N), delivered (k) and saved counts stay distinct.

**Save contract v2, `ordered-image-set`.** The claim binds `{version, count N, accepted MIME set, profile}`. The profile is the job's existing G13 or G13b profile, and slice S9 extends G13b to `kling-4.0-image:sequential-image-set`. Members may be PNG, JPEG or still WebP per [D5](decisions.md#still-webp-and-per-model-output-formats), with dimensions decoded within the profile; the fixed 2048² PNG constraint goes away. The Kling pair becomes a v2 contract with N = 2 and PNG only.

**Member outcomes.**

| Outcome | Classification | Effect |
| --- | --- | --- |
| `saved` | Passed D5 | Published in the manifest |
| `refused` | A deterministic D5 refusal: decode warning, over the profile, or a MIME outside the contract | Final. Recorded by position with its reason; the attempt continues. |
| `failed` | A provider-reported failure (H3 `failed_images`) | Final. Recorded apart from Save refusals; never fetched. |
| `undelivered` | No entry and no failure at that position | Final. Never fetched or retried. |
| `unavailable` | (i) The entry's link fails `mediaResponse`'s URL and address policy before the first request: not HTTPS, or not a public host or address (`download.ts:91, 100`). Today `invalid()` (`:8`) throws one error for that check and for transfer failures, so S1 gives the pre-request check its own policy error. Any later failure is transient, including a redirect to a blocked host, which reaches `unavailable` only through (iii). (ii) The stored ToAPIs `expires_at` ≤ now before the member's turn, including before a try or during D9's backoff: that member and every later unresolved one, with zero further requests. (iii) A transfer still failing after D9's last try. | Recorded by position with its reason; the rest publish. |
| Transient (not final) | `download.ts` maps every non-200 (403, 404, 429, 5xx) to one error, so there is no per-member classifier. Transport errors, stalls, timeouts, ENOSPC and a crash count too. Never terminal on a first try. | One D9 try for the set. The next try fetches only positions without a retained member (see Between tries). |

A lost fence and a clean shutdown release the claim outside the retry budget (`auto-save.ts:182`). The set publishes one fenced manifest once every position has a final outcome and at least one member is `saved`. If none is, Jobs shows Download failed and Gallery gets no tile. The outcomes then live on the job: the `image_job` row that holds the save intent records the counts and each position's state with a sanitized reason, in the transaction that sets the `failed` hold. `gallery_member` cannot hold them, since it needs a `gallery_image` parent (`installation-schema.ts:45–46`). An H3 result with an empty `result.data[]` and N `failed_images` ends this way. Today the adapter normalizes it to `failed` and drops `failed_images` (`toapis/image.ts:169–174`); it must return the N positions instead, and Jobs lists them as `failed` after a restart.

**Expiry.** Today the pre-attempt expiry path clears the intent without publishing (`auto-save.ts:166–168`). For a set, expiry before or during a try instead makes every unresolved delivered position `unavailable`, keeps the verified members and the retained ones that pass their re-check, and publishes under the claim's fence with zero provider requests and no transfer slot. With no saved member, the intent expires as today.

**Between tries.** Today each try has a fresh token and deletes its staged files when it ends (`auto-save.ts:130, 209`). After a failed try, the worker instead retains the set's verified members for the next one. Their files keep the name of the try that wrote them, and an in-memory per-job map, beside the signed links in `deliveries`, holds each one's path, MIME, dimensions, size and SHA-256. The map also keeps each final outcome so far (`refused` with its reason, `failed`, `undelivered`), so a later try or expiry finalization never fetches a refused position again or loses its reason. Retention admits members in position order while the bytes retained by all sets not running stay within 1,200 MiB, and a set finalizing on expiry stays charged until it publishes or unlinks them; it unlinks the rest, and the next try fetches them again. Before a manifest includes a retained member, the try re-checks its size and SHA-256 under the verification slot; a mismatch unlinks it and fetches that position again, or makes it `unavailable` after expiry. Remove, key replacement, a hold and clean shutdown drop the entry and unlink its files at once, and publication renames them into the manifest. A crash leaves them to startup reconciliation, so the next try fetches every position.

**Recovery.** While the links may still work (Poyo.ai's 3 days, ToAPIs' `expires_at`), Jobs offers **Retry missing positions** for `unavailable` members. It reads the recorded task again and fetches only those positions under a new fence. It publishes a new manifest revision only if the committed `set_attempt` still equals the revision it read, so this path, unlike automatic Save (`storage.ts:339`), replaces a saved set. The revision carries the saved members forward with their files and `writing_attempt` unchanged. When an earlier position becomes saved, the parent's cover, MIME, dimensions, size and digest follow it. A retry that turns `unavailable` into a deterministic `refused` publishes that final state. A failed, expired or fence-lost retry leaves the published revision untouched and deletes only the files it wrote. `refused`, `failed` and `undelivered` positions are final. Once the links have expired, Jobs warns before Remove that Download again cannot recover the set.

**Concurrency and bounds (D9).** A set takes one of the two image Save transfer slots for its whole attempt, so a single image can still use the other. A single image may wait behind one long set; that delay is accepted. Members download serially, each verified through the shared verification slot, and each buffer is released before the next fetch. Transfer time is at most N × the profile's deadline: 15 × 75 s standard, or 10 × 241 s at 8K. Verification adds up to N × `verifySeconds` (5 s, or 13 s at 8K). Slot waits and publication fall outside both. Staged disk per attempt reaches N × the profile byte limit: 1,200 MiB standard (15 × 80 MiB) or 2,570 MiB at 8K (10 × 257 MiB for the S9 series), so two concurrent 8K sets stage 5,140 MiB. Sets waiting between tries retain at most 1,200 MiB more, so the Save disk budget is 6,340 MiB. An ENOSPC is a handled failure. `budget.qualification.test.ts` runs two concurrent maximum-size sets with three more in backoff, one of them finalizing on expiry, against the memory and disk budget.

**Approved M7 amendment, 2026-12-10.** When [layer decomposition](SPEC-layer-decomposition.md#admission-and-release) ships, single images, ordinary sets, 8K sets and layer sets share one durable reservation queue within the 6,340 MiB staging budget. Persist the full attempt reservation and its queue position before staging. Persist the original arrival position across restart and backoff. A retry re-enters contention at its original position only after its backoff ends and cleanup of its prior attempt is verified. For a live ordinary or 8K set this requires the atomic transition to its retained-byte charge. For a restarted set this requires release of its charge after all orphans are removed. An eligible waiter needs a free transfer slot and enough capacity for its additional bytes. Reserve newly freed capacity for the oldest waiter whose backoff and cleanup have finished. If an older retry becomes eligible, its original position takes precedence over a younger waiter. Capacity waits consume zero Save tries.

Each active save holds one transfer slot throughout its attempt. A single image reserves its 80 MiB or 257 MiB profile allowance before staging, with the same cleanup and admission rules. Keep the 1,200 MiB limit on ordinary and 8K files retained between tries. When an ordinary or 8K try enters backoff, keep the full reservation until every file outside its retained set is verified removed. Then atomically replace that reservation with a charge for the actual retained bytes. Count this charge toward the full reservation at retry admission. Release the charge only when every staged file is either owned by a published manifest or verified removed. Expiry can still publish the verified members without a provider request or transfer slot. For unresolved staging outside that manifest, keep the existing charge through publication and restart until cleanup succeeds. Before the retention transition this is the full attempt charge. After the transition it is the recorded retained-byte charge. Expiry never restages files or reacquires a full reservation. Reconcile interrupted transitions on restart.

**Reservation acceptance.** Test two 8K sets in backoff with one small retained file each. A third 2,570 MiB set waits while both full charges are held. In the uninterrupted fixture, expire the backoff while an unlink still fails. Check that the retry uses no new try or staging and keeps its queue position. Each verified cleanup reduces its charge to the exact retained size and lets that retry compete for its remaining bytes and a slot. Also expire the result links while the unlink fails. Verify the retained members publish, expiry sends zero provider requests, and restart with the unlink still failing and the other 8K charge still full. Verify that the published members survive, the full charge continues to block the waiter and cleanup releases it without provider requests. Also exercise expiry after the retention transition with two other full 8K charges in the pool. Make one retained member fail its digest recheck and fail its unlink. The other verified members may publish. Assert that the exact pre-expiry retained-byte charge persists across restart until verified removal, with zero new reservations or provider requests.

In a separate pool-pressure case, keep two 2,570 MiB cleanup charges and grant an ordinary 1,200 MiB set. With a transfer slot free, a single 257 MiB image must wait until enough bytes are released. While the 257 MiB image is still queued, leave the ordinary set’s full charge held by a failed cleanup with both transfer slots idle. An 80 MiB single image stays queued with zero Save tries until cleanup frees its allowance.

In a separate crash fixture, lose the in-memory retention map before either cleanup finishes. Both full charges still count at startup. Reconciliation removes every orphan of each attempt, including its previously retained files, before releasing that attempt’s charge to zero. A crash after a verified transition to retained bytes instead keeps that recorded charge until orphan removal is verified. The retry refetches every position. At retry admission, an 8K set retaining 100 MiB with 3,770 MiB reserved elsewhere acquires 2,470 MiB more. One additional reserved byte keeps it queued without consuming a Save try. Layer attempts release their full reservation after verified publication or complete cleanup accounts for every staged file.

**Schema.** The canonical DDL changes in these ways:

- `gallery_image`: `set_attempt` names the committed manifest revision. A set parent's MIME may be PNG, JPEG or WebP (today `set_attempt IS NULL OR mime='image/png'`). `requested` (2–15), `delivered` (1 ≤ delivered ≤ requested) and `profile` are NOT NULL exactly when `set_attempt` is, and Save and reads enforce the profile.
- `gallery_member`: today's `attempt` becomes `set_attempt`, the manifest revision that lists the member, and a new `writing_attempt` names the try that wrote its file. `position` 1–15. `state` is `saved`, `refused`, `failed`, `unavailable` or `undelivered`; `reason` is NULL exactly when `state='saved'`. `writing_attempt`, MIME, width, height, size and digest are NOT NULL exactly when `state='saved'`. MIME is PNG, JPEG or WebP. Width and height vary within the 16,384-pixel edge. Size is 1–269,484,032 bytes, the 8K profile's bound.
- `checkMember` and `image-set.ts` read the set's stored profile instead of `standardProfile`.
- The member filename pattern accepts positions 1–15. Every member path, in `checkedSet`, `entry`, `finishRemoval`, `recover` and retirement (`storage.ts:174, 219, 273, 292, 349`), derives from the member's `writing_attempt`, never the parent's `set_attempt`.
- Every unlink of a final member file, in retirement, ambiguous-commit cleanup and a losing attempt's cleanup, first checks that no saved member of the committed revision references that file's `writing_attempt` and position. Today's per-attempt cleanup checks only whether its attempt is still the parent (`image-set.ts:84–88`), so retry C could carry retry B's files forward and commit before B's cleanup deletes them. `gallery_member` is keyed `(job_id, position)` (`installation-schema.ts:54`), so publication collects the retired members' paths from their `writing_attempt` inside the publishing transaction and unlinks them after commit. A mixed-attempt revision survives replacement cleanup, startup reconciliation and whole-set Remove, with a test for each.

Under [D3](decisions.md#delivery-and-migrations) this is a new canonical schema with a `v3` marker. It carries the final limits for the largest profile from S1 onward, so no `v4` follows within this family. Startup and recovery refuse `v2`, `v1` and bare-UUID directories before taking the lock or opening the database, leave them intact, and give backup-and-new-directory guidance. The `v3` marker includes [layer storage](decisions.md#layer-storage)'s placement fields only if that spec is approved before S1 merges; S1 does not wait for it. The bump needs owner sign-off before rollout ([open question 1](#open-questions)).

**Reads.** Gallery shows one tile per set. The cover is the first `saved` member; today's reads assume position 1 (`storage.ts:423, 440`). The badge reads "N images" when all are saved and "k of N" otherwise, where k counts saved members. The detail view lists positions in order, shows gaps with their reasons, and loads only the selected member, so the tab's 594 MiB read cap holds. `checkedSet` skips positions that are not `saved`. Each saved member has its own byte-identical download; "download all" is deferred.

Hashing every member on every read does not scale, since 15 × 80 MiB is 1.2 GB. Integrity instead uses a per-process verified-state cache:

- Entries bind the exact committed `(job_id, set_attempt)` and each member's (dev, inode, size, ctimeNs). Publication seeds them with each newly saved member's identity after its rename.
- A tile verifies only the cover. A member is fully verified the first time it is served. Full-set checks may run in the background under a read permit.
- A GET or HEAD of any member lstat-checks every cached saved member of that revision and fully re-verifies, under a read permit, each one whose identity changed, as `storage.ts:440` does today. Any failure marks the whole set unavailable.
- After the file I/O and before serving, the identity and the committed manifest are checked again, as today.
- `remove()` evicts the set's entries, and a restart clears the cache.

**Jobs and replay.** Each job lists its members by position and state, with requested, delivered and saved counts and "Saving k of N" while it runs. Refresh, Retry download, Retry missing positions and replay read the recorded task ID only. Every path, including restart, lost acknowledgement and failed or expired downloads, sends zero additional generation POSTs.

## ToAPIs sequential sets

**2026-12-19.** For new Seedream sets, offer only 5.0. Keep the 4.0, 4.5 and 5.0 Lite contracts below for existing jobs under the [availability hold](decisions.md#toapis-seedream-and-seedance-10-availability). Verify 5.0 at 3K with PNG, including restart, partial delivery and Retry missing positions. Keep H3 as the representative for ordinary sets.

Each `sequential-image-set` requires all five checks.

1. A typed page descriptor binding the Seedream wire mapping above, N 2–15.
2. References 0–13, with references + N ≤ 15, through G10b exactly as the model's `reference-image-edit` admits them: public URLs and local JPEG or PNG.
3. The k ≤ N delivered rule, with `undelivered` positions.
4. Fixtures for `result.data[]` and `expires_at`, including expiry mid-set.
5. The unknown-price rule for `"auto"`, with a regression test that G10c's per-request quote is not reused.

Seedream 5.0 Pro's key becomes **provider unsupported** with the quoted lines above.

## Slices

Before 2026-12-20, the spec required every slice to run the D2 fixtures, which are listed in the Kling spec, and each slice except T1 to pass a built-app journey: Review → Queue → automatic Save → restart and renew the session → disable fixture traffic → reopen and download each member. Since then, S1 on `ideogram-v4.6` and `-edit` and T2 on `minimax-h3-image` text-to-image represent the set families, T3 keeps its Seedream sequential checks, and later work follows its [test tier](decisions.md#testing-by-contract-family). Expected deltas are against 566.

| Slice | Scope | Δ tag-blocking |
| --- | --- | --- |
| **T1** | Record ToAPIs `doubao-seedream-5-0-pro` `sequential-image-set` as provider unsupported, with page evidence. [`verdictItem`](../scripts/media-catalog/coverage/operations.ts) reports the reason recorded for each verdict. Data only, no journey. | −1 A |
| **S1** | The generalized set: contract v2, `v3` schema, member outcomes, recovery, read cache, Gallery and Jobs UI, the `n`-aware price rule with the reference formula, and Images. Representative: `ideogram-v4.6` and `-edit`, n 1–8, "At most C credits". The Kling pair journey must keep passing. | −2 C |
| **S2** | Per-image rows with documented maxima: `flux-3-klein`(+edit) on the shipped per-image rate, `grok-imagine-image-2.0` text and edit with the reference formula, `ideogram-v4.5`(+edit) | −6 C |
| **S3** | `kling-4.0-image` text and edit, n 1–9 on the 8K profile, plus the n = 10 rule; serial 8K members are measured in `budget.qualification.test.ts` | −2 C |
| **S4** | `gpt-4o-image` (text, edit), `gpt-4o-image-edit`, `gpt-image-1.5` (text, edit), `gpt-image-1.5-edit`; unknown price above n = 1 | −6 C |
| **S5** | `seedream-4`(+edit) with the combined rule; `seedream-4.5`(+edit) at 1–6; `seedream-5.0-lite`(+edit) at 1–15 with the 10 + 15 fixture | −2 C (4.5 and 5.0 Lite keep their custom-size C) |
| **S6** | `kling-o1-image-edit`, `kling-o3-image`(+edit) | −3 C |
| **S7** | `wan-2.7-image` and `-pro`, text and edit | −4 C |
| **S8** | No-maximum rows: `flux-dev` (text, edit), `flux-schnell`, `grok-imagine-image-quality` (text, edit). Each offers n = 1 and lists 2 and above as [listed gap 3](SPEC-catalog-engine.md#the-tag-blocking-count), a value left out because no bound is documented; the optional [paid checks](#paid-checks) can widen a text row to 1–5. [Coverage classification](../scripts/media-catalog/coverage/tags.ts) lists the unbounded count values as gap 3 once the family qualifies multiple outputs. | −5 C, whether or not the probes run; a text row stays C if its probe states a maximum above 15 |
| **S9** | Kling series completion: n 2–10, every size, 4K and 8K with G13b extended to the series, and reference-driven series from 1–10 URLs or local files. G16 preselects 8K at 1:1 for new drafts, and G15 matches a local reference 1 as on the `kling-4.0-image` edit. Both quote unknown under the series rate rule. Elements stay with their own family. | −1 C |
| **T2** | ToAPIs "more than one output", with D2 fixtures on `minimax-h3-image` text-to-image: H3 Image n 1–10 with positions and `failed_images`, and Flare/Sunburst official 2.6 n 1–4 (text and edit each). The six Seedream text and edit `n` obligations turn from B to C, and a test asserts that coverage counts them while held. *Note (2026-12-10):* so do `kling-image-4.0`'s two, opened to 1–9 on 2026-12-09; the one-output default then offers them (below). | −1 B, +6 C (net +5); measured −1 B, +8 C (net +7) |
| **T3** | ToAPIs Seedream 4.0, 4.5 and 5.0 `sequential-image-set`; pins `n` to 1 on their text and edit, which clears the six T2 obligations | −3 A, −6 C (net −9); measured 574 → 565 |

S1 comes first. S2–S9 and T2 depend only on S1, and T3 depends on T2; land T3 straight after T2 so the +5 is short-lived. T1 is independent. The total is −36 whether or not S8's probes run, less one for each text row whose probe states a maximum above 15. The count peaks 5 above its pre-T2 value between T2 and T3. *Note (2026-12-10):* T2 adds +8 C, not +6, because ToAPIs `kling-image-4.0` opened `n` to 1–9 on 2026-12-09. Those two items stay C until the separate count-defaults change, so T3 still clears six and the peak is 7. *Note (2026-12-10):* that change offers `kling-image-4.0` text and edit 1–9 from 1, on the T2 machinery: top-level `n`, delivery order (the page states no position or `failed_images`), and Review's refund line from its per-delivered-image settlement (`generation.md:98`). The price above one image stays unknown, with no local estimate. Tag-blocking 560 → 558 (C −2).

### Paid checks

Recorded Poyo.ai spend is at least 100 credits: two 50-credit H3 Max generations (`tasks/todo.md:51`, 2026-11-24; [release clips](decisions.md#release-clips), 2026-12-06). The [docs-first](decisions.md#docs-first) cap is 2,000 credits per provider since 2026-12-09 (500 before). Put any probe in the grouped plan first, and before each call total the recorded and provisional spend again and give the owner a heads-up. S8 clears without paid probes. If you run any, start with `flux-schnell`. Widen each text row only when its result meets the criteria below. Each probe asks for n = 5 on a text-to-image operation. The Flux probes send `1024x1024`, a custom value under the pattern `^\d+x\d+$` that the pinned catalog gives both rows ("Custom WIDTHxHEIGHT values are supported") rather than a documented size, so the published formula fixes the charge:

1. `flux-schnell` text-to-image first: 1.048576 MP × 5 × 0.48 ≈ 2.52 credits.
2. `flux-dev` text-to-image: 1.048576 × 5 × 4 ≈ 20.97 credits.
3. `grok-imagine-image-quality` text-to-image at 1K: 5 × 8 = 40 credits.

That is at most about 63.5 credits, each checked against `credits_amount`. A text-to-image probe does not settle an edit operation's `n`, so Siluet buys no edit probes: `flux-dev` and `grok-imagine-image-quality` edit keep n = 1 with 2 and above as listed gap 3 (D11).

Each probe has one disposition:

- Only a rejection can show a maximum. One that states 15 or less settles the operation: offer 1 to that maximum. A stated maximum above 15 is a known bound outside Save's envelope: offer 1–15, and the operation stays C until Save covers the rest or the owner approves a scope change.
- An acknowledgement only proves the task queued. Offer 1–5 only once the task finishes with 5 images or the provider states the count, and list the tail above 5 as gap 3.
- Anything else, including a generic 400, short delivery or a failed task, settles nothing: keep n = 1 with gap 3, and send no second probe.

Stop probing an operation once it has a recorded disposition.

### Checks

Before 2026-12-20, the spec required every check below for each slice. Since then, S1, T2 and T3 run every check. Later slices run the Review check, the focused adapter and `budget` tests, the exact bodies at the minimum and maximum of N and the price rule from the acceptance list, coverage and drift, and whatever else their [test tier](decisions.md#testing-by-contract-family) names, including a built-page check for any new control.

- Check Review for a custom size, a published size or example, a fixed ratio and tier, and an automatic or omitted size. Verify any stated default belongs to that operation and that missing pixels add no warning or consent.
- the focused adapter, queue, `gallery/image-set`, `auto-save`, `gallery`, `budget` and `budget.qualification` tests
- `bun run --bun build`
- `bun run --bun test:browser --workers=1 tests/browser/<slice>.spec.ts`
- `bun run catalog:coverage --write` and `bun run catalog:drift`

Then confirm the delta against the regenerated count.

**Acceptance for S1, T2 and T3 (later slices per their tier):**

- exact bodies at the minimum and maximum of N, and N = 1 on the single-image contract
- short delivery: 2 of 3 publishes with position 3 `undelivered` and distinct requested, delivered and saved counts
- more than N entries, a non-image entry, and on H3 a duplicate or out-of-range `image_index`
- on H3, a failure between two successes: the badge counts saved members and the failure stays apart from refusals; an empty `result.data[]` with N failures records N `failed` positions on the job, shows Download failed with them after a restart and creates no tile
- one refused member, and one whose link fails the URL policy, beside saved ones; a redirect to a blocked host retries and then becomes `unavailable`
- `expires_at` passing mid-set, and during D9's backoff after one member verified: that member publishes and the rest become `unavailable`, with zero further requests
- a transient failure at position N: the next try re-checks the retained members, fetches only the missing position, and after the last try the rest publish
- a refused position, then a transient failure, then expiry during backoff: the refusal keeps its reason and is never fetched again
- retained members: Remove during the wait unlinks them; with more than two sets in backoff, retention stays within its cap and the next try fetches the rest
- Retry missing positions, a retry that fails or loses its fence, and the expired-link warning before Remove
- a mixed-attempt revision through replacement cleanup, restart reconciliation and whole-set Remove, and retry C committing before retry B's cleanup runs
- crash, ambiguous commit and lost-fence cleanup for N > 2
- the read cache: a same-size rewrite of an unselected member after the cache is warmed, the same rewrite after a restart caught on that member's first serve, and Remove concurrent with a read
- the `v2`, `v1` and bare-UUID refusals with zero lock acquisitions and database opens
- the price rule at n = 1 and n > 1, with and without a rate that reads `n`, with references, and on ToAPIs with `"auto"`
- replay across restart with zero POSTs

## Boundaries

- **Always:** keep set member files and the manifest private. Keep result URLs, keys and prompts out of the manifest, Jobs, logs and browser storage; Jobs shows a prompt only from the [prompt store](SPEC-stored-prompts.md) ([owner decisions](decisions.md#owner-decisions-2026-12-09)).
- **Ask first:** the `v3` schema bump, which invalidates development installations, and any paid check, which needs a heads-up under [docs first](decisions.md#docs-first).
- **Never:** quote N from a rate that does not read `n`, retry generation to recover a set, or save more images than were requested.

## Open questions

1. **`v3` schema bump.** The council approved it under D3's pre-release precedent. *Owner sign-off needed* before rollout, because it refuses every current development installation until the owner moves to a new data directory. Until the owner says otherwise, implementation proceeds under that precedent.
2. **Kling series default.** *Decided by the owner on 2026-12-09 and implemented on 2026-12-10:* every count control starts at 1, or at the smallest count the provider's docs allow ([decision](decisions.md#owner-decisions-2026-12-09)). The Kling series accepts 2–10, so it starts at 2, its documented minimum, although the page documents 4. G16 no longer keeps a count at its schema default.
