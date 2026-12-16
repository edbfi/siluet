# ToAPIs Nano Banana 3 Standard pricing

**Approved for implementation, 2026-12-15 (council).** This updates the December 12 evidence for [D1](decisions.md#credit-estimates) and the [catalog engine](SPEC-catalog-engine.md#pricing). It applies only to `gemini-nano-banana-3` text generation and ordinary edits on `POST /v1/images/generations`.

## Settlement by delivered count

Land the reader and consent checks first. The current bundle can still supply an old one-image estimate while the published feed omits Standard. Update the collector next, verify the published rates and then refresh the bundle.

The [generation reference](https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3/generation.md) still matches `d63bcd62…`. It fixes the requested `n` at 1 (88–90), describes a single text result (238), separates input count from output count (121) and bills actual deliveries (791, 795–801). Only the layer rule there names a cap of 30. The [global guide](https://toapis.com/model-guide/gemini-nano-banana-3) now warns of multiple deliveries even on **Generate / Edit**. The sources agree on the per-image basis. Neither the requested count nor the reservation establishes the final charge.

## Acceptance

- At each collection, fetch this model’s current generation Markdown and compare the SHA-256 of the response bytes with the reviewed descriptor’s `markdownSha256`. A read failure or digest mismatch gaps Standard for this run, even if the price card still matches. Require one **Task Mode** selector inside the pricing card with **Generate / Edit** selected and **Image Upscale** and **Layered Images** both unselected. A reference-image toggle on the same card conflicts with this reviewed layout. Require the exact model and global USD record. A missing, conflicting or ambiguous selector gaps this model, as does an unavailable pin.
- Match each visible tier to a distinct ordinary row whose key and parameters specify the resolution and omit `task`. Exclude the three upscale and four layer rows by matching keys and parameters. Reject an unknown, duplicate or missing mode or tier. Require every ordinary tier’s visible label to contain just its resolution followed by this exact notice after the existing text normalization.
  > Billed per actual output image; 1 image pre-authorized on submit, settled by actual output count if multiple images are generated (up to 30 images)
- On those four rows together require numeric `max_results: 30`, `estimated_price_type: "maximum_reservation"` and `estimated_price` equal to one unit. Match the displayed USD and estimated credits per image to the rate and public conversion. Keep `per_image`, `results`, `image`, the sole matching default and the 0–14 routing-only count with no surcharge. A missing, hidden, mixed or changed notice or inconsistent billing evidence gaps Standard. Never strip arbitrary text, accept a range of counts or relax another guide’s one-result rule.
- Keep the v1 `request` container and `references: { covered: 14 }`. In the **feed only**, add `basis: "delivered"` to each Standard resolution tier. This identifies the amount reserved for one image and prevents existing resolution-only readers from treating fresh prices as known totals. Never send this marker to ToAPIs. Retain the 8K rate as evidence. Forced tasks, unsupported counts and unoffered tiers cannot authorize Queue. Verify all four marked rows and the allowance in publication and the byte-for-byte bundle separately from D11 freshness.

### Review, Queue and Jobs

- For the two existing operations only, show a fresh matching advertised unit rate with its source, expiry and regional caveat. Use the same unknown-total rule for every local feed, including older resolution-only rates. A compatible older rate can inform the per-image figure only. Missing, stale or incompatible evidence supplies no figure. Preserve historical claimed quotes.
- A 4K Review at the observed rate could read “Total unknown. The global rate is $0.04 (about 8 credits) per delivered image. Siluet requests one image. ToAPIs reserves one image’s price and charges for actual delivery. Its guide warns of up to 30 images. If several arrive, you may be charged for all of them and Gallery saves none.” Keep the risk disclosure even without a rate. Label the rate per delivered image. Show no price when the rate is unavailable. Never display a known request total, batch total or credit maximum.
- Require the existing initially unchecked unknown-total acceptance on every fresh Review, with wording such as “I accept the unknown total, including charges for multiple images that Gallery cannot save.” Bind the disclosure, quote and acceptance through claim for text, URL and local edits. Preserve separate upload terms, D4 and access checks. Keep integer `n: 1`, omit `task`, hold 8K and reject unsupported inputs. A multiple-image result stays in Jobs with reported billing, zero downloads, no Save and no automatic resubmission. Record the delivery conflict independently of 8K for both operations under D11’s Gallery gate until reconciled or qualified. Both already count under D. Clearing 8K alone must leave this gate open. Grant no new output capability or release exception.

### Verification

Exercise the captured layout with original fixtures. Mutate the notice, reservation type, count, price, default conditions, selectors, mode keys, reference terms and Markdown pin independently. Prove older readers miss the marked price. Check 1K–4K for text and 1–14 references with current and legacy feeds, gaps and expiry. Verify stale or unaccepted terms transfer nothing, one accepted claim submits once, claimed replay survives restart, one verified image reopens offline and several billed images stay held. Recheck the public sources at implementation and record the coverage diff. Keep the generation descriptor and shared status pins watched. The pricing change alone retains the five pending operations and unoffered options from the [December 12 review](#december-12-billing-evidence). The [catalog rules](SPEC-catalog-engine.md#families-and-admission) cover the subsequent format choice.

After the collector lands, dispatch the pricing workflow. Check all four marked tiers and 14 covered references in the published feed before copying it into the bundle. Enforce this completeness check on both feeds for release alongside the independent D11 freshness check.

## December 12 billing evidence

The [generation reference](https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3/generation.md), re-read on 2026-12-12 at SHA-256 `d63bcd6200269a7cd2e43aba6601deea9c440ed09f41190bcf501bb7365ee74f`, keeps the ordinary terms reviewed on December 11 (`bec2d518…`). Omit `task` (61), send integer `n: 1` (88–90) and use up to 14 references (121, 224). Standard generation produces one image (238). Text and reference edits pay the same per-delivered-image tier rate without input surcharges (795–797). The submission identity, status route, settlement and global or mainland China rate lookups appear at lines 482–498, 785, 791 and 801. The [account catalog](https://docs.toapis.com/docs/en/api-reference/account/pricing/catalog) derives the pricing region from the account. This is the basis for Review’s regional caveat. The old `237c82b…` generation pin documented billing per request.

The [global model guide](https://toapis.com/model-guide/gemini-nano-banana-3), re-read on 2026-12-12, shows **Generate / Edit** selected in the pricing card. All four visible rows match the embedded one-result USD quotes. The embedded Standard record has four rows that omit `task`, three for `upscale` and four for `layer`. Its input reference count is routing-only over 0–14. The layer quotes allow up to 30 delivered results and estimate a four-image deposit. The parameter table and schema already list `svg_layering`, but it has no Task Mode button or quote row. A new Task Mode button or an unknown `task` in a quote row gaps Standard pending review.

The API bills layered SVG for two images (SVG and preview). It describes dedicated batch upscale prices and a deposit for 1–14 inputs, whereas the guide’s upscale rows still quote one result at ordinary amounts. The batch rate is unresolved. Neither mode can borrow an ordinary rate.

| Ordinary resolution | USD per delivered image | Estimated credits for one image | Studio eligibility |
| --- | ---: | ---: | --- |
| 1K | 0.02 | 4 | Available |
| 2K | 0.025 | 5 | Available |
| 4K | 0.04 | 8 | Available |
| 8K | 0.06 | 12 | Held under G13d |

These are the existing bundled amounts at the [public conversion](https://toapis.com/pricing) of 200 credits per USD. Review identifies the advertised global-site rate and explains that the creator’s account region can change the charge. Jobs uses confirmed provider billing for settlement.

Five Phase 3 keys remain pending for batch upscaling, text-to-layer generation, image splitting, text-to-SVG and image-to-SVG (62–64, 787–800). Compared with December 11, batch upscaling updates one existing key. SVG adds two because text requires a prompt while the reference mode does not. Track the new ordinary fields as unoffered options: `output_format`, `metadata.grounding`, `metadata.thinkingConfig` and, for edits only, `metadata.media_resolution` (105–115, 169–214).
