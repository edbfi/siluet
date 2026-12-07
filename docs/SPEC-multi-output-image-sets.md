# Multi-output image sets

**Proposed; pending council review** (2026-12-07). [Roadmap](SPEC.md) · [Catalog engine](SPEC-catalog-engine.md#coverage-and-the-tag) · [Kling ordered image set](SPEC-kling-ordered-image-set.md) · [D5](decisions.md#d5--verify-gallery-images-before-saving) · [D9](decisions.md#d9--save-automatically) · [D11](decisions.md#d11--v010-waits-for-full-d2-coverage)

The creator asks one image request for N images, follows it in Jobs, and reopens every delivered image in provider order after restarting Siluet. This spec turns the [two-panel Kling series](SPEC-kling-ordered-image-set.md) into a general ordered set of 1–15 members. It then opens the `n` counts and the ToAPIs Seedream sequential sets that the Phase 3 family "multi-output and image sets" holds. Unless this spec changes it, keep everything the Kling spec established: the claim, replay, attempt-unique member files, the fenced manifest commit, startup reconciliation, private reads and whole-set Remove.

## Baseline

At `03059d5`, `bun run catalog:coverage` reports a tag-blocking count of 566. Forty of those items belong to this family:

- **35 C:** Poyo.ai image operations that queue with `n` pinned to 1.
- **4 A:** ToAPIs `sequential-image-set` on `doubao-seedream-4-0`, `-4-5`, `-5-0` and `-5-0-pro`.
- **1 B:** ToAPIs image "more than one output", anchored on `doubao-seedream-4-0` text-to-image.

Poyo.ai image already qualifies the class through `klingSetKey`. A C item clears only when the operation has no other C reason. Seedream 4.5 and 5.0 Lite (four operations) keep a C for undocumented custom sizes ([question 11](SPEC-catalog-engine.md#open-questions)) after `n` opens. This family can therefore clear at most **36**.

Qualifying the ToAPIs class turns each ToAPIs `n` item from B into C. That applies to Seedream 4.0, 4.5 and 5.0 text and edit, Flare and Sunburst official 2.6 text and edit, and H3 Image text and edit: 12 operations. Slice T2 must leave none of them incomplete.

## Evidence

On 2026-12-07 the Markdown pages were read anonymously and hashed with SHA-256. The `kling-4-0-image.md` digest matches the existing pin. Domains agree with the pinned catalog (`ec73207`) and the OpenAPI projection (2026-11-26) except where stated. The pins go beside each adapter test with the fixtures.

| Poyo.ai rows (`image-series/<page>.md`) | `n` domain and source | Billing for N | Page SHA-256 |
| --- | --- | --- | --- |
| `flux-3-klein`, `-edit` | 1–4, default 1 (`flux-3-klein.md:45`) | Per image: `n * resolution_credits` | `5bfab0667f87fdf5…` |
| `flux-dev`; `flux-schnell` | Integer, default 1, **no maximum** in the page, catalog or OpenAPI (`flux-dev.md:157–161`, `flux-schnell.md:129–133`) | `output_megapixels * number_of_images * rate`, which depends on usage, so the price is unknown | `113218b643e24480…`; `f8924bf365a16d3b…` |
| `gpt-4o-image`, `-edit` | enum 1–4 (`gpt-4o-image.md:143–151`) | Catalog: fixed 4 per request. Model page: "per generation". **Unit for N undocumented.** | `f41d964d20faf8aa…` |
| `gpt-image-1.5`, `-edit` | enum 1–4 (`gpt-image-1.5.md:148–156`) | Fixed 2 per request, "per generation". **Unit for N undocumented.** | `b396f8d1194fe514…` |
| `grok-imagine-image-2.0` | 1–4 (`grok-imagine-image-2-0.md:18, 153`) | Per image: `number_of_images * price_table + refs` | `edf706d7bc0b2d96…` |
| `grok-imagine-image-quality` | Minimum 1, **no maximum** (`grok-imagine-image-quality.md:144–148`) | Per image: `number_of_images * resolution_credits + refs` | `93dde5a2879b232b…` |
| `ideogram-v4.5`, `-edit` | 1–8 (`ideogram-v4-5.md:29`) | Per image: `n * quality_credits` | `c803eb83ee8a713c…` |
| `ideogram-v4.6`; `-edit` | 1–8. `files` has one entry per image (`ideogram-v4-6.md:37, 61`; `ideogram-v4-6-edit.md:52, 66`). | Per image. The catalog adds: "undelivered images are refunded"; the edit is "never above the quote". | `d75ca432044607b6…`; `2ef31917bc26a43b…` |
| `kling-4.0-image` | 1–9 independent; 2–10 with `enable_sequential` (`kling-4-0-image.md:45–46`). PNG, in order (`:58`). | Per image: `n * resolution_credits + refs` | `a6728387ab8f2a4f…` |
| `kling-o1-image-edit`; `kling-o3-image`, `-edit` | 1–9 (`kling-o1.md:29`; `kling-o3.md:30`) | **Disputed.** The catalog formula is per request, while the `n` text says billing "is based on … `n`" and the model pages say "per image". | `6dee9793a6cc4f79…`; `9fed0be8093b0e57…` |
| `seedream-4`, `-edit` | 1–15, and `image_urls` + `n` ≤ 15 (`seedream-4.md:25–26`) | **Disputed.** The catalog charges 5 per request and the model page says "per generation". The `n` text says credits are "pre-deducted based on this count and partially refunded" (`:189–191`). | `3e66311d1477884b…` |
| `seedream-4.5`, `-edit` | 1–6 (`seedream-4-5.md:314–317`); the catalog says 1–15 (question 8) | **Disputed**, as for Seedream 4 | `2d7089c624a17ee2…` |
| `seedream-5.0-lite`, `-edit` | 1–15 (`seedream-5-0-lite.md:317–320`) | **Disputed**, as for Seedream 4 | `0e7e132ef2785b6b…` |
| `wan-2.7-image`, `-pro` | 1–4 (`wan-2-7-image.md:32`) | **Disputed.** The schema says "charged by image count" (`:293–294`). The catalog charges per request, and the model page says "per generation". | `a6af3a403fd6186b…`; `5b0b6af0da8c7af9…` |

Model pages (`poyo.ai/models/<slug>/llms.txt`) are the source of the "per image" and "per generation" wording above. Each one also says "Failed tasks are not charged". **Results.** `data.files[]` carries `file_url` and `file_type` (`task-management/status.md:50–79`, `26a5e20eb2ab053d…`), and generated files stay accessible for 3 days (`:653`). Array order is kept as the set order. Only Kling's series documents that the order means something.

| ToAPIs rows (`images/<page>/generation.md`) | Evidence | Page SHA-256 |
| --- | --- | --- |
| `doubao-seedream-4-0`, `-4-5`, `-5-0` | `n` is 1–15. "Passing `n > 1` alone does not automatically enable sequential mode." Several images need `metadata.sequential_image_generation: "auto"` with `sequential_image_generation_options.max_images` 1–15, and references plus outputs must be ≤ 15 (`seedream-4.0.md:86–92, 159–188`; the same text at `4.5:86–92, 156–185` and `5.0:88–94, 176–205`). `max_images` is a maximum. Results are in `result.data[].url`, and `expires_at` falls 30 days after completion (`4.0:244–262`). | `274d1130d3d3ed74…`, `3cc845419fef5d51…`, `5778d12d9702e073…` |
| `doubao-seedream-5-0-pro` | "supports `1` or omitted only (sequential multi-image generation is not supported)" (`seedream-5.0-pro.md:88`, again at `:174`). **Provider unsupported** for `sequential-image-set`. | `9cdcd224fba110fe…` |
| `minimax-h3-image` | 1–10. "The actual number of successful images may be lower than requested" (`minimax-h3-image/generation.md:37`). | `9b34e37d3f5e020b…` |
| `gpt-image-2.6-{flare,sunburst}-official` | 2–4 from the typed descriptors. Slice T2 re-reads the page and pins it. | — |
| Status | `result.data[]` is an array of `url`, with `expires_at`. Billing comes per task (`tasks/image-status.md:359–381`). | `d24f21751cbc8029…` |

## Request and composer

- **One control.** Add **Images**, an Ark UI number input over the operation's offered domain. Its default is 1, or 2 on a series, and Review repeats the value. A count is not a tier, so [largest output by default](decisions.md#largest-output-by-default) leaves it at the minimum. Refuse values outside the domain on the server before provider contact.
- **Combined rules.** Add these as reviewed rules with negative fixtures:
  - On Seedream 4, `n` ≤ 15 − `len(image_urls)`. Seedream 4.5 and 5.0 Lite state no combined rule, so they need no such check.
  - On ToAPIs Seedream, `max_images` ≤ 15 − references.
  - On Kling 4.0 text and edit, `n` = 10 belongs to `enable_sequential: true` (`kling-4-0-image.md:46`), so the independent operations offer 1–9 and the rule covers 10 through `sequential-image-set`.
  - On ToAPIs Seedream text and edit, `n` is fixed at 1 with sequential mode disabled. Counts above 1 are covered by `sequential-image-set` (`seedream-4.0.md:92`).
- **Wire mapping.** Send the documented field verbatim: Poyo.ai `input.n`, and on ToAPIs `n` together with the fixed object `metadata.sequential_image_generation_options: {max_images: n}`. That object is a reviewed wire mapping of the count, not a creator-facing nested-object option, so it does not touch the nested-object class. Live batches keep one image per request and refuse `n` > 1.

## Price and Review

**A count is a billed quantity.** A rate quotes a request with `n` > 1 only when its reviewed form reads `n`, that is, when its formula multiplies by `n` or `number_of_images`. Every other rate keeps quoting `n` = 1 and shows an unknown total for N with the reason "billing for more than one image is not documented", which leads to D1's unknown-price consent.

This rule matters most for fixed per-request blocks such as GPT, Seedream and Wan. Without it, a 15-image Seedream 4 request would quote 5 credits. Where the documentation settles to the delivered images and never exceeds the quote (Ideogram 4.6 edit), Review labels the total "At most N credits". Per-image rows show "N images × r". The estimate assumes N images are delivered. Jobs shows the provider-reported credits separately: Poyo.ai `credits_amount` and ToAPIs `billing`.

Review shows these items before Queue:

- the count and its order semantics: "series, in order" for a series and "N independent images" otherwise
- each image's expected size and Gallery limit
- an upper bound on the total transfer: N × the job profile's byte limit
- whether the provider may deliver fewer images, with the refund statement where one is documented

## Result, Save and Gallery

**Delivered set.** A finished result must hold 1 ≤ k ≤ N image entries, each with a usable URL. A Poyo.ai entry needs `file_type: "image"`, and a ToAPIs entry is a `result.data[]` element. More than N entries, or any non-image entry, holds the whole result. An ordinary `n` = 1 job that returns several images stays held as today.

Accept k < N on every row. Seedream 4, Ideogram 4.6, H3 Image and ToAPIs `max_images` document short delivery, and holding k paid images would lose them. Jobs reads "k of N delivered", and the stored claim records both counts.

**Save contract v2, `ordered-image-set`.** The claim binds `{version, count N, accepted MIME set, profile}`. The profile is the job's existing G13 or G13b profile, and slice S9 extends G13b to `kling-4.0-image:sequential-image-set`. Members may be PNG, JPEG or still WebP per [D5](decisions.md#still-webp-and-per-model-output-formats), with dimensions decoded within the profile; the fixed 2048² PNG constraint goes away. The Kling pair becomes a v2 contract with N = 2 and PNG only.

**Concurrency (D9).** One set holds one of the two Save transfer slots for its whole attempt. It downloads and verifies members serially through the shared verification slot and releases each buffer before fetching the next. The per-member transfer deadline is the profile's, so an attempt lasts at most N × that deadline. Staged disk can reach N × the profile byte limit: 15 × 80 MiB standard, or 9 × 257 MiB at 8K. An ENOSPC is a handled failure.

**Member outcomes.**

| Outcome | Classification | Effect |
| --- | --- | --- |
| Transient | Transport error, stall, timeout, 5xx or 429, ENOSPC, crash, lost fence | Fails the whole attempt: clean up its files, use one D9 try, and restart the next eligible retry from position 1, as in the Kling spec. |
| `refused` | A deterministic D5 refusal: decode warning, over the profile, or a MIME outside the contract | Recorded by position with its reason. The attempt continues. |
| `unavailable` | A delivery that the existing Jobs retrieval outcomes classify as expired or unavailable. This includes a ToAPIs `expires_at` that passes before the member's turn and Poyo.ai's 3-day window ending mid-set. | Recorded by position with its reason. The attempt continues. |

The attempt publishes once every position has an outcome and at least one member is verified. If no member verifies, Jobs shows Download failed and Gallery gets no tile. A published set with refused or unavailable positions is final: Retry download is not offered for those positions, because the outcome cannot change. Remove followed by Download again starts a whole new attempt.

**Schema.** `gallery_member` changes in these ways:

- `position` is 1–15.
- `state` is `saved`, `refused` or `unavailable`, with a reason code.
- MIME, width, height, size and digest are required for `saved` and NULL otherwise.
- The parent records `requested` and `delivered`.
- The filename pattern accepts positions 1–15.

Under [D3](decisions.md#delivery-and-migrations), this is a new canonical schema with a `v3` marker. Startup and recovery refuse `v2` and earlier installations before opening the database, with backup-and-new-directory guidance.

**Reads.** Gallery shows one tile per set, using the first saved member as its cover, with a badge reading "N images" or "k of N". The detail view lists positions in order, shows refused or unavailable gaps with their reasons, and loads only the selected member, so the tab's 594 MiB read cap holds. Each saved member has its own byte-identical download; "download all" is deferred.

Hashing every member on every read does not scale, since 15 × 80 MiB is 1.2 GB. Integrity instead uses a per-process verified-state cache keyed by member (dev, inode, size, ctimeNs):

- The first read of a manifest revision verifies all saved members serially, as the Kling spec does.
- Later reads stat every member and fully hash only the one served.
- Any stat mismatch, including a same-size rewrite that changes ctime, drops the cache and makes the whole set unavailable once a full verification fails.
- A restart clears the cache.

**Jobs and replay.** Each job lists its members by position and state, with "Saving k of N" while it runs. Refresh, Retry download and replay read the recorded task ID only. Every path, including restart, lost acknowledgement and failed or expired downloads, sends zero additional generation POSTs.

## ToAPIs sequential sets

Admitting `sequential-image-set` on Seedream 4.0, 4.5 and 5.0 needs five things:

1. A typed page descriptor binding `sequential_image_generation: "auto"` and the `max_images` mapping above, with `n` equal to it.
2. The references-plus-outputs ≤ 15 rule, with references through the existing G10b public-URL path.
3. The 1 ≤ k ≤ `max_images` delivered rule.
4. Fixtures for `result.data[]` and `expires_at`.
5. The ToAPIs "more than one output" class, qualified in slice T2.

Pricing stays on ToAPIs unknown-price consent, as for other derived rows. Seedream 5.0 Pro's key becomes **provider unsupported** with the quoted lines above.

## Slices

Every slice runs the D2 fixtures, which are listed in the Kling spec. Each slice except T1 also passes a built-app journey: Review → Queue → automatic Save → restart and renew the session → disable fixture traffic → reopen and download each member. Expected deltas are against 566.

| Slice | Scope | Δ tag-blocking |
| --- | --- | --- |
| **T1** | Record ToAPIs `doubao-seedream-5-0-pro` `sequential-image-set` as provider unsupported, with page evidence. Data only, no journey. | −1 A |
| **S1** | The generalized set: contract v2, `v3` schema, member outcomes, read cache, Gallery and Jobs UI, the `n`-aware price rule, and Images. Representative: `ideogram-v4.6` and `-edit`, n 1–8. The Kling pair journey must keep passing. | −2 C |
| **S2** | Per-image rows with documented maxima: `flux-3-klein`(+edit), `grok-imagine-image-2.0` text and edit, `ideogram-v4.5`(+edit) | −6 C |
| **S3** | `kling-4.0-image` text and edit, n 1–9 on the 8K profile, plus the n = 10 rule; serial 8K members are measured in `budget.test.ts` | −2 C |
| **S4** | `gpt-4o-image` (text, edit), `gpt-4o-image-edit`, `gpt-image-1.5` (text, edit), `gpt-image-1.5-edit`; unknown price above n = 1 | −6 C |
| **S5** | `seedream-4`(+edit) with the combined rule; `seedream-4.5`(+edit) at 1–6; `seedream-5.0-lite`(+edit) at 1–15 | −2 C (4.5 and 5.0 Lite keep their custom-size C) |
| **S6** | `kling-o1-image-edit`, `kling-o3-image`(+edit) | −3 C |
| **S7** | `wan-2.7-image` and `-pro`, text and edit | −4 C |
| **S8** | No-maximum rows: `flux-dev` (text, edit), `flux-schnell`, `grok-imagine-image-quality` (text, edit). Depends on [question 1](#open-questions). | −5 C if settled, otherwise 0 |
| **S9** | Kling series completion: n 2–10, every size, 4K and 8K with G13b extended to the series, and reference-driven series from 1–10 URLs or local files. Elements stay with their own family. | −1 C |
| **T2** | ToAPIs "more than one output": H3 Image n 1–10 and Flare/Sunburst official 2.6 n 1–4 (text and edit each), plus the ToAPIs Seedream `n` rule | −1 B, with 0 C added |
| **T3** | ToAPIs Seedream 4.0, 4.5 and 5.0 `sequential-image-set` | −3 A |

S1 comes first. S2–S9 and T2 depend only on S1, and T3 depends on T2. T1 is independent. The total is −36 if S8 settles and −31 if it does not.

**Checks.** For each slice, run:

- the focused adapter, queue, `gallery/image-set`, `auto-save`, `gallery` and `budget` tests
- `bun run --bun build`
- `bun run --bun smoke --workers=1 tests/browser/<slice>.spec.ts`
- `bun run catalog:coverage --write` and `bun run catalog:drift`

Then confirm the delta against the regenerated count.

**Acceptance per slice:**

- exact bodies at the minimum and maximum of N
- short delivery k < N
- more than N entries, and a non-image entry
- one refused and one unavailable member beside saved ones
- expiry mid-set
- a transient failure at position N
- crash, ambiguous commit and lost-fence cleanup for N > 2
- a same-size member rewrite caught by the read cache
- the `v2` marker refusal
- the price rule at n = 1 and n > 1, with and without a form that reads `n`
- replay across restart with zero POSTs

## Boundaries

- **Always:** keep set member files and the manifest private. Keep result URLs, keys and prompts out of the manifest, Jobs, logs and browser storage.
- **Ask first:** the `v3` schema bump, which invalidates development installations, and any paid check, which needs a heads-up under [docs first](decisions.md#docs-first).
- **Never:** quote N from a rate that does not read `n`, retry generation to recover a set, or save more images than were requested.

## Open questions

1. **No-maximum `n`** (`flux-dev`, `flux-schnell`, `grok-imagine-image-quality`; [question 11](SPEC-catalog-engine.md#open-questions)). *Recommendation:* run one paid probe per row at n = 5 and the smallest size: about 2.5, 21 and 40 credits, cheapest first, about 64 Poyo.ai credits in total. A validation rejection that states a maximum settles it. If the probe is accepted, offer 1–5 and record the tail as listed gap 2, since a check could not settle it. Until then, offer only `n` = 1 and the rows stay C.
2. **Disputed billing units** (GPT, Seedream, Kling O1/O3, Wan). Queuing at unknown price clears coverage without any spend. *Optional:* a paid probe at n = 2 per family reads `credits_amount`, about 85 credits at most, and would let a reviewed form quote N.
3. **Partial publication.** Is publishing a set with refused or unavailable positions acceptable, or should Save stay strictly all-or-nothing as the Kling pair is? *Recommendation:* publish, because the creator has paid for every delivered image.
4. **Short delivery on silent rows** (GPT, Flux, Grok, Kling, Wan). The recommendation accepts k < N. A council that wants exact-N there should say so before S2.
5. **Schema bump timing.** Should `v3` also carry [layer storage](decisions.md#layer-storage)'s placement fields, so development installations are refused once rather than twice? *Recommendation:* yes, if the layer spec is approved before S1 merges.
