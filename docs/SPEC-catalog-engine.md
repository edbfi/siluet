# Catalog engine · V1

**Revision 7, 2026-11-26. Approved for slice-by-slice implementation after six council rounds (2026-11-26).** Applies the round-6 text fixes and keeps the owner's answer on sizes: support whatever the providers support. Implements Models 1 in the [capability map](SPEC.md#remaining-deliverables-and-release-checks) under [D2](decisions.md#verification-by-contract-family), [D4](decisions.md#d4--optional-filtering-on-media-requests), [D5](decisions.md#d5--verify-gallery-images-before-saving) and [D6](decisions.md#d6--verify-downloaded-video-structure-in-typescript), on top of the [media catalog](SPEC-media-catalog.md) and [per-mode Save limits](SPEC-video-save-limits.md). v0.1.0 waits for full D2 coverage ([D11](decisions.md#d11--v010-waits-for-full-d2-coverage)). Every slice here lands before the tag. The [remaining-work inventory](catalog-engine-inventory.md) assigns each pair to a slice or a question.

## Objective

Today the creator can choose eleven hand-written operations on five models. The engine turns verified contract families into data. Each `(provider, exact model ID, route, operation)` row is derived from evidence and checked mechanically. A row that passes becomes **contract-covered**, and Siluet queues it through its family's verified adapter.

What the creator sees:

- The picker lists every derived row by family as Queue-eligible or Review-only, with one plain reason.
- Review for a contract-covered row says: "Same request path as verified *H3 Max* on Poyo.ai. Options from Poyo.ai's schema dated 2026-11-26 (`ec73207`). This model was not tested individually."
- Review also shows the D4 acknowledgement or disclosure, the expected output type, the Save limit, the access note and the estimate or unknown price.
- Results save automatically when Gallery can verify them, including still WebP. Anything else is held with a clear message in Jobs.

Contributors get one ledger with a state and evidence for every pair, a coverage report that counts what blocks the tag, and a drift check.

## Families and admission

A family is its provider, route, request and acknowledgement envelope, status route and recovery, result envelope and Save contract. A row joins a family only with evidence for its exact ID covering all six:

- **Request:** the pinned catalog schema and the model's OpenAPI spec (Poyo.ai), or the model's page (ToAPIs).
- **Acknowledgement:** the documented submit response.
- **Recovery:** the family's verified recovery, unchanged.
  - Poyo.ai: no correlation. Job code tells the kind, as for H3 Max.
  - ToAPIs image (verified Seedream): no correlation is sent. A lost acknowledgement leaves the job uncertain, and it is never resubmitted. Image jobs never set `business_id`, because `image-job-store.ts` reads it as the video marker.
  - ToAPIs video (verified Seedance): `client_business_id` on the row's route.
- **Status route:** Poyo.ai's shared `GET /api/generate/status/{task_id}`. A ToAPIs image page must name or link the generic `GET /v1/images/generations/{task_id}` ([image status](https://docs.toapis.com/docs/en/api-reference/tasks/image-status)). Seedream 5.5's page names it in its curl example. The `gpt-image-2` page does neither, so that row is Review-only.
- **Result:** the documented completed envelope with a media URL.
- **Save:** an output that D5 or D6 verifies.

`service_type` and `execution_mode` are part of the evidence. All 173 in-scope entries at `ec73207` (162 at `747e5d7`) read `generate` and `async`, and a row that differs is pending.

| Family | Representative | Qualified classes today | Added here, with the model that qualifies each |
| --- | --- | --- | --- |
| Poyo.ai image, `POST /api/generate/submit`, D5 | `seedream-5.5`, `z-image` | prompt; enum options; `output_format` png/jpeg; 1–10 ordered public URLs in `image_urls`; local JPEG/PNG | boolean (`prompt_extend`) and integer (`seed`) on `qwen-image-2.1` (G4); free text: question 6; custom `WxH` sizes on `mai-image-2.7` (G6); 11–16 ordered references on `minimax-h3-image`, at most 10 of them local, and 11–14 on `nano-banana-pro-edit`, and a second-role reference input (`reference_image_urls`, 0–4 URLs or local files) on `ideogram-v4.5-edit` and `-v4.6-edit` (G6b); still WebP (G1) |
| Poyo.ai video, same route, D6 | `h3-max` | prompt; enum options; integer `duration` | boolean (`audio`) and optional integer (`seed`) on `wan3.0-text-to-video`, free text (`negative_prompt`) on `wan2.5-text-to-video` (G7); first and first-and-last frames from public URLs (G8) and from local JPEG or PNG files (G8c: `local frames`, which then covers every key that queues URL frames, 36 keys over 21 model IDs, of which 21 keys rest on silent format docs; dissent: offer only the 15 documented keys, the ready fallback; the input-following ruling it inherits from G8 was taken under the owner's delegation, pending the owner's confirmation), and `reference_image_urls` (G8b), on `h3-max`; number: question 3 |
| ToAPIs image, `POST /v1/images/generations`, D5 | `doubao-seedream-5-5` | prompt; `size`; 1–10 ordered public URLs; local JPEG/PNG; `metadata.output_format` | other exact IDs (G10a); output format, boolean and integer options, each qualified on the first admitted row that carries it (G10a); up to 16 references on `minimax-h3-image` (G10b) |
| ToAPIs video, `POST /v1/videos/generations`, D6 | `seedance-2-5` | prompt; duration, resolution, ratio; `first_frame` and `last_frame`; one `reference_video` for edit | other exact IDs (G11a); frames on them (G11b); image references, frames with image references and one reference video for generation (G11c, on the first admitted row of each); source edit on other IDs (G11d) |

A qualifying model is promoted to **verified** for its class: the seven D2 fixtures and one built-app journey from Queue to verified Save and offline reopen. The ToAPIs video adapter now accepts only `seedance-2-5` in its task envelope (`toapis/video.ts`). G11a generalizes it to the row's submitted ID. A page whose response names another model, such as MiniMax-H3's, needs a reviewed rule that states which model name the response must carry. Subjects and non-URL characters (`sora-2-vvip` personas) are Phase 3.

Verified representatives keep their reviewed descriptors. The deriver cross-checks them and fails on any disagreement, but never rewrites them. The engine reads no wire name as a role. Only reviewed **family conventions** do, each with its quote:

- `image_urls` as ordered image references on Poyo.ai images (Seedream 5.5: "Optional 1–10 reference image URLs").
- `n` as output count where its description begins with "Number of output images" or "Number of images to generate". At `747e5d7` that covers every in-scope `n` but `ideogram-vector-1.0/text-to-vector` ("Output count, from 1 to 8") and `kling-4.0-image` ("Number of images. When enable_sequential is false: 1–9"), which each need a reviewed note. Any further sentence that constrains `n` needs a reviewed rule. For example, `seedream-4` says "The total of image_urls plus n must not exceed 15", and its `image_urls` keeps `maxItems: 10`, so the rule allows `min(10, 15 − n)` references: 10 with `n: 1`.
- `duration` as output seconds where the schema or page says so (H3 Max: "`duration` is an integer from 5 through 15 seconds").
- **Frame roles (G8).** Each frame slot of a Poyo.ai `first-frame-to-video` or `first-and-last-frame-to-video` row is typed `{wire, index?, role, quote}` from a reviewed role note bound to its row's catalog hash. The quote gives the provider's role for that slot and stands in the catalog's description of the slot's wire (H3 Max `image_urls`: "Starting frame and optional ending frame"), or, where the schema names no role, in a pinned docs page's review at its SHA-256 (PixVerse V6 Max, whose schema says only "Exactly one public HTTP or HTTPS image URL for image-to-video"). Array slots take their index; scalar wires such as `start_image_url` and `end_image_url` take none. A row without a quoted role for each slot stays pending ("role not quoted"). The composer, Review, the request preview and Jobs name the slots **Starting frame** and **Ending frame**.

Any other mapping needs a reviewed note that quotes the provider. A row whose operation needs an unqualified input stays pending and names the class.

**One output per request.** Siluet sends `n: 1` only where a documented count field accepts 1. Without a count field, the row needs evidence that its mode returns one output: a schema, page or result envelope that says so for that mode, or the catalog entry's billing statement, bound by the row's price basis (Recraft V4.1: "credits per request; each request returns exactly one image"), or, for Poyo.ai `text-to-video`, the row's own model-page result example under the conditions below (G7). Seedream 5.5 has no `n`: its Poyo.ai schema says "Generate one image", and its ToAPIs page says "Ordinary generation returns one image". Otherwise the row is pending. Derived rows start at one request and zero retries. A completed result with more than one image is held in Jobs, and nothing from it is saved.

Each new representative has that evidence for the mode it qualifies:

- `qwen-image-2.1` text-to-image: "The Qwen Image 2.1 API generates one image from text" (OpenAPI `info.description`). It replaces `qwen-image-3`, whose schema, OpenAPI spec and page state no output count.
- ToAPIs `minimax-h3-image` edit, for more than 10 references: `n`, "Number of images to generate, range 1-10", sent as 1. The page accepts "up to 16" reference URLs and names `GET /v1/images/generations/{task_id}`. It does not say that order matters, so Review promises no order. Its wire shape follows a reviewed rule bound to the page's hash. In ratio and `auto` modes Siluet always sends `resolution`, so the unseen `4K` default never applies. With an explicit `WxH` `size` it sends neither `resolution` nor `aspect_ratio`, because "Explicit pixel `size` cannot be combined with `resolution` or `aspect_ratio`, even when they are `auto`". The negative fixture sends an explicit `size` with `resolution`. Its explicit sizes ("total pixels in the range 655360-20000000") fit Gallery's 20 MP from G13; once G10b admits the row, a `4K` tier whose output size the page does not document is offered with the Review statement.
- Poyo.ai `minimax-h3-image` edit, for 11–16 references (G6b): its closed OpenAPI input says "Generate one image. With image_urls, edit or combine the reference images." A reviewed note reads that input-level sentence as covering both modes. G6 accepts the same reading for `mai-image-2.6`, `-2.6-flash`, `-2.7` and `-2.7-flash`, whose inputs say "Generate one image. With image_urls, edit or combine the reference images." (`mai-image-2.6*`: "Generate one PNG image."). Its `image_urls` says "Images are numbered by their order in the array", so Review may promise order on this row. The same reading is declined for `gpt-image-2.5-fixed`, `-2.5-flare`, `-2.5-sunburst`, `-2.6-fixed`, `-2.6-flare` and `-2.6-sunburst`. Their inputs say "Generate one image, or edit reference images when image_urls is non-empty" (`gpt-image-2.5-fixed`'s: "or use reference images"), where "one image" belongs to generation only. The `-fixed` OpenAPI inputs state no output count. Their edit modes stay pending at any reference count, with [question 9](#open-questions).

**A model page's result example (G7).** A Poyo.ai video row's own model page (`https://poyo.ai/models/<slug>/llms.txt`) is evidence of one output for `text-to-video` when the example response shows exactly one file, the mode has no count field, the page's batch control repeats runs, and the page has one model-level Output Schema, no output shape that varies by mode and no multi-output prose for text mode that contradicts the example. Under those conditions the example may come from another of the row's modes. The note quotes the example's `files` and "Completed media is in `data.files`." from the same Output Schema section, so a page that splits its output by mode loses the rule. Siluet checks the three page conditions on the body when it binds the page and on every drift run, rather than only stating them. The third check is lexical, so the binding also reads each body against it. The example's file name is also the only evidence of the output container: a row whose example is not an MP4, the one container Gallery saves (D6), is held Review-only with question 11 ("Poyo.ai's example output for this model is WebM, which Gallery cannot save yet"), as `omni-flash` and the three Veo 3.1 Official rows are. G4a's silent image pages stay pending until a slice re-reads them under the same rule. From G8 the same rule is evidence of one output for `first-frame-to-video` and `first-and-last-frame-to-video`, under the same three page conditions, with the third checked against that mode's prose.

**More than 10 Poyo.ai references.** A request carries at most 10 local files, one full window of the 10-uploads-per-60-s limit (`poyo-upload-window.ts`), Siluet's rolling form of Poyo.ai's fixed 60-second window. Any references beyond them must be public URLs. G6b qualifies the class on Poyo.ai `minimax-h3-image` with 11 and 16 references, at most 10 of them local, and `nano-banana-pro-edit` offers its documented 1–14 under the same limit. The limit counts every local file in the request, including those in a second-role input such as Ideogram's `reference_image_urls`. With more than 10 local files, Review names the limit and offers no Queue: "Poyo.ai takes at most 10 uploaded files in one request. Replace N of them with public image links." Queue then sends nothing and uploads nothing. Its billing is quoted as an unknown price, because its formula counts references (`reference_image_count * input_image_credits`).

## Deriving and validating rows

**Poyo.ai.** The capability catalog ([`747e5d7`](https://github.com/PoyoAPI/poyo-devtools/blob/747e5d75319585d66396a3c05bd1b97d9390ce74/artifacts/capability-catalog.json), 2026-11-19, sha256 `eebbc67…`) holds 252 entries. 162 are in scope: those whose category gives an image or video result, plus the two music-prerequisite IDs. G2c re-pinned to the newest head on 2026-11-27 ([`ec73207`](https://github.com/PoyoAPI/poyo-devtools/blob/ec7320720913a55f955e1bf6a651e9c38bd356c5/artifacts/capability-catalog.json), 2026-11-26, sha256 `844ed1d…`, 266 entries, 173 in scope), and the [inventory](catalog-engine-inventory.md#re-pin-to-ec73207) records its evidence diff. G2c lands before G4, so every queueing slice derives from `ec73207`. After that, a re-pin lands only when `catalog:drift` reports a change.

**Re-pins.** Every re-pin, G2c included, is one reviewed "data and rules" PR. It shows the evidence diff, re-binds or retires every reviewed rule and override whose hash it makes stale, and shows the resulting coverage and tag-blocking diff. It re-dates the D2 baseline and moves the v2 price feed to the same revision. G12 freezes the D2 baseline. After G12, any re-pin before the tag reopens G12's recount. Otherwise the tag uses the frozen revision, and the release notes record the drift since then.

`scripts/media-catalog/sources/poyo-<rev>.json` holds a deterministic projection of the in-scope entries: `model_id`, `category`, `status`, `service_type`, `execution_mode`, `input_schema` with descriptions, and `billing`. It is canonical compact JSON (sorted keys, no whitespace), about 313 KB, under the 500 KB hook. `biome.json` adds `!!scripts/media-catalog/sources` and `!!src/lib/shared/media-catalog/poyo-rows.json` to `files.includes`, so formatting never expands them. The upstream revision, upstream SHA-256, projection SHA-256 and MIT notice sit beside it.

**Poyo.ai OpenAPI specs.** The "OpenAPI Specs" section of the [docs index](https://docs.poyo.ai/llms.txt) lists one spec per model page. On 2026-11-26 the index lists 175 files, and 147 English specs cover 210 IDs, including 157 of the 162 in-scope entries at `747e5d7`. The five without a spec are discovery-only. At `ec73207` the specs cover 160 of the 173: the eight added LTX, Recraft and Sync IDs have no spec and take the catalog's state alone. G2a writes `scripts/media-catalog/sources/poyo-openapi-<date>.json` in the same canonical form. It holds:

- the index digest and a manifest of all 175 listed files with their SHA-256
- for in-scope IDs only, the model's own resolved `input` schema, stored once per distinct schema and keyed from each ID

Local `$ref`s are resolved, and a remote `$ref` fails the projection. The projection keeps `example` and `examples` keys, because reviewers quote them. A throwaway measurement on 2026-11-26 found no remote `$ref` and 95 distinct input schemas for the 157 IDs, about 192 KB with examples. At `ec73207` it found 98 schemas for 160 IDs, about 198 KB with examples. A test keeps the file under the 500 KB hook. G2c re-projects with the re-pin. The [inventory](catalog-engine-inventory.md#poyoai-openapi-specs) records the digests and counts.

`bun run catalog:derive` turns both projections, the ledger and reviewed overrides into `src/lib/shared/media-catalog/poyo-rows.json`. A test keeps it under the 500 KB hook, and a build check keeps the client bundle within a recorded budget. The app never fetches a catalog at runtime.

**ToAPIs.** ToAPIs publishes no schema. Each docs page gets one descriptor, `src/lib/shared/media-catalog/toapis/<page>.ts`, with:

- exact IDs, route, status route, recovery and operations
- every documented field, sent or not: wire name, kind, range or enum, default and quote
- the D4 state, output formats, the Save bound with its quote and the rate key
- the page URL, access date and SHA-256 of its Markdown rendering

**Validation.** Queue validates the serialized body it will send, including `n`, the D4 field and media URLs. It adds no defaults before validating. A Poyo.ai body is valid only against both the catalog schema and the model's OpenAPI `input`. A row without an OpenAPI spec validates against the catalog alone. Where one source is closed, a field that only the other lists is a contradiction for that option: it is never offered, and its state is unknown with question 7. The negative fixtures are `gpt-image-2.6-fixed` with `resolution` and `poyo-ai/image-translator` with `protect_text`, `synthesis_on_image` or `translate_on_image`. Beside each sits an omitted-field fixture that passes. `gpt-image-2.6-fixed` without `resolution` validates even though the catalog gives it `default: "1K"`.

**Effective defaults** are resolved separately for Review, pricing and Save. The applicable sources are the catalog schema and the OpenAPI input for a Poyo.ai row with a spec, the catalog alone for a row without one, and the page for ToAPIs. An omitted field takes its documented default only when every applicable source lists the field and all agree on the default. A field that one source lists and another omits has an unknown default. A default that is missing, disputed or unknown is unresolved.

**Unresolved defaults.** When a creator-selectable field's effective default is unresolved and the merged schema accepts the field, the composer preselects an explicit value from the shared domain and sends it. That value counts as the creator's choice, so Review, the price and the Save bound follow it. The default rule applies only to fields Siluet omits. If an omitted field's unresolved default affects Review, the price or the Save bound, Review says "provider default, not documented", and the price is unknown. An image row's Save then uses the stated Gallery limit with the [Review statement](#gallery-size-limits), and a video row whose Save bound depends on it stays Review-only. For example, `gpt-image-2.6-fixed`'s output tier is unknown: only the catalog lists `resolution` and its `1K` default, and the closed OpenAPI input does not accept the field, so Siluet omits it.

**Resolution and size tiers** ([G16](#largest-output-by-default-g16)). Every resolution or size tier field the composer sends, whether or not its default is resolved, preselects its largest eligible tier and sends it explicitly. That value counts as the creator's choice, as above. An optional field omitted for the model default stays omitted: `size` on `mai-image-2.7` and `-flash` edits follows the reference image, and their 2K `resolution` tier applies once a ratio is picked.

**`seed` is the one exception** (G4). It is optional and omitted when empty, because the source says "Omit to use a random seed" and the seed bounds no Review, price or Save. Its domain is JSON safe integers. Where no source documents its maximum, its obligation stays unknown with [question 11](#open-questions), as a count without one does. G6 applies the same rule to the fields a source says to omit for the model default: `output_compression` on `gpt-image-2.6-flare` and `-sunburst`, `background` on `ideogram-v4.6` and `-edit` ("Omit for the model default"), and `size` on `mai-image-2.7` and `-flash` edits. Each is omitted when empty, and the composer offers an optional enum's empty value as "Model default".

**Disputed domains.** Where both sources list a field with different limits, values in the shared domain stay eligible. The disputed values are an explicit coverage gap: `catalog:coverage` reports them as unknown with both quotes, and the [inventory](catalog-engine-inventory.md#disputed-domains) lists them. For example, `seedream-4.5` `n` is 1–15 in the catalog and 1–6 in its OpenAPI input. The engine's fixed `n: 1` is unaffected. Each value takes one state: 2–6 are Phase 3 multi-output obligations, and 7–15 are unknown with [question 8](#open-questions). Where Poyo.ai's sources disagree on whether two values combine, Siluet refuses the pair, and coverage reports it unknown with question 8 and both quotes.

`src/lib/shared/media-catalog/schema.ts` is an in-repo validator for the constructs the catalog and the OpenAPI specs use:

- `type`, `properties`, `required`, `additionalProperties`, `enum`, `default`, `minimum`, `maximum`, `minLength` and `maxLength`
- arrays with `items`, `minItems` and `maxItems`, and `format: uri`
- `allOf`, `not`, `if`/`then`/`else`, and `anyOf` whose branches are `required` lists or `properties` with `required`
- `pattern`, from an allowlist only. That holds `\S`, `^https?://`, `^https?://\S+$` and `^\d+x\d+$`. The validator runs the pattern on the value.

`oneOf`, `contains`, `const`, `x-*` keys, nested objects, untyped properties and every other pattern are outside it. At `747e5d7` the other patterns are the `size` patterns of `gpt-image-2.5` and `2.6` Flare and Sunburst and of `mai-image-2.6` and `2.7` with their Flash IDs, the `WIDTHxHEIGHT` branch of the `seedream-4.5` and `seedream-5.0-lite` `size` `oneOf` and their edit IDs, and `ideogram-v4.5-edit`'s `size` and `data:image` URL patterns. Fourteen entries use `oneOf` and five use `x-server-validation` (see the [inventory](catalog-engine-inventory.md#option-classes-in-the-pinned-schemas)). The OpenAPI specs add `const`, `minProperties` and `maxProperties` in two specs each. A `discriminator` on `model` in two specs only selects each model's branch. Such a construct keeps the row pending, or only the operations no reviewed disposition covers, if it touches a required input or the whole schema. Otherwise that option has no covered path yet.

A **reviewed rule** expresses one cross-field constraint, quotes it and records the SHA-256 of the schema it was checked against. A reviewed **override** may only narrow a row. Either goes stale when the hash changes, and every construct and rule has a negative fixture. Pending is per operation. An operation without a valid minimal request (prompt, required inputs, defaults), or with a construct that no reviewed rule or disposition covers on that operation, stays pending. A construct on every operation keeps the whole row pending.

**Patterned sizes.** A `WxH` value matching a schema pattern is offered only under a hash-bound rule for the provider's dimension range, divisibility, aspect and tier constraints. `flux-3-klein` is the model case. Its `size` is exactly `oneOf` [an enum of seven ratios, `pattern: ^\d+x\d+$`], and its schema says "Custom dimensions must each be 256-4096, divisible by 16, and accompanied by an explicit matching resolution", where the long edge selects 1K, 2K or 4K. The rule replaces that exact `oneOf` and validates both branches: a listed ratio passes the enum, and explicit dimensions pass the pattern and then the range, divisibility and tier checks. Its tests cover a listed ratio, an unlisted ratio and explicit dimensions with the wrong tier. Without such a rule, only the listed ratios are offered.

Each family outside the allowlist gets its own hash-bound typing rule with the provider's checks. Siluet sends canonical `WxH`, never the whitespace or `X` the patterns tolerate. Each rule's tests cover a listed value, an unlisted one and explicit dimensions that fail each check.

- **`gpt-image-2.5` and `2.6` Flare and Sunburst (G6).** The listed ratios and `auto`, or custom sizes "divisible by 16, max edge 3840, aspect ratio at most 3:1, and total pixels 655360–8294400". The billed tier follows total pixels ("up to 1572864 is 1K, up to 4194304 is 2K, larger is 4K"), or the selected `resolution` if it is higher. `auto` is billed at the `1K` tier. The billed tier is a computed price dimension, and its rule lives with the price form ([Pricing](#pricing)). Poyo.ai's catalog bills a custom size at the selected `resolution` instead ("Uses resolution, except custom WIDTHxHEIGHT at 2K with more than 4194304 pixels is billed at 4K"), so the two differ only at a custom size at `1K` above 1,572,864 px, whose price is unknown (question 8). While Poyo.ai's sources disagree, `auto` refuses `2K` and `4K`: the docs and schemas say it "works with any `resolution`", and the catalog billing note says "auto size only supports 1K" (question 8). `background: "transparent"` requires `output_format` `png` or `webp`.
- **`mai-image-2.6` and `-flash` (G6).** The listed ratios, or custom sizes with "both sides divisible by 32, each side at least 768, and total pixels at most 2359296". `resolution` does not apply to them. `size` is "Ignored when image_urls is provided", so edit rows never send it.
- **`mai-image-2.7` and `-flash` (G6).** The listed ratios, or custom sizes with "both sides divisible by 16, each side at least 768, and total pixels at most 4194304", "used exactly as given". Edit rows may send it. Without it, "the output follows the aspect ratio of the first reference image at about 1 megapixel", which Review states. `background: "transparent"` requires `output_format` `png` or `webp`.
- **Ideogram: `ideogram-v4.5-edit`, `ideogram-v4.6` and `ideogram-v4.6-edit` (G6).** One rule per ID, each bound to that schema's hash. All three take `auto` and the listed values, or explicit sizes:
  - `ideogram-v4.5-edit`: "Minimum dimension 256; multiples of 32; at most 4194304 pixels; aspect ratio at most 6:1", only on "an unmasked regular edit".
  - `ideogram-v4.6`: "sides of 256-4096 pixels, multiples of 32, and an aspect ratio within 1:6 and 6:1". "Sizes above 4194304 pixels use the 4K price and do not support very_low", so the rule refuses `quality: very_low` on an explicit size above 4,194,304 px, and the price follows the 4K tier, which the price form computes. `auto`, `1:1`, `1:1 HD` and the ratio presets are always 2K ("very_low only exists in the 2K tier"), so `very_low` is accepted with them.
  - `ideogram-v4.6-edit`: the same checks as `ideogram-v4.6`, and non-`auto` sizes "are only allowed for regular edits without mask_url". With `auto`, `very_low` is always 2K and accepted. Other `auto` edits "are quoted from the source image area (4K if it cannot be read)", "never above the quote", which Siluet cannot read for a URL source, so they quote the 4K cell as a maximum.

  On the edit IDs the rule replaces the schema's top-level `allOf`, including `size: auto` under a mask or `edit_precision: high`, at most three `reference_image_urls` with a mask, and `ideogram-v4.6-edit`'s `background` and `context_window` branches. `edit_precision: "high"` forces `size: "auto"`, refusing listed ratios and explicit sizes alike, and on `ideogram-v4.6-edit` it refuses `background`. With any explicit size, Siluet sends `edit_precision: "regular"` explicitly. URL fields take only the `https?://\S+` branch, and Siluet never sends a `data:image` URI, because local files go through Poyo.ai uploads. The rule still checks the stricter `data:image/<type>;base64,` form on `ideogram-v4.6-edit`. Explicit sizes are offered only within Gallery's 20 MP (G13); a size over it has no covered path. Every Ideogram range fits it: at most 4096×4096, 16,777,216 px.
- **`seedream-4.5` and `seedream-5.0-lite`, with their edit IDs (G4, G5).** The rule replaces the `oneOf`. The enum branch passes as listed. G4 offers every listed value; from G13 that includes `seedream-4.5`'s `4K`, whose output size no source documents, with the Review statement. Neither source documents a dimension range or tier for the `WIDTHxHEIGHT` branch, so custom sizes are unknown with [question 11](#open-questions). The object branch is a nested object and is never sent.

At `ec73207`, `ideogram-v4.6` and `-edit` carry the same kinds of pattern. G2c only records them as data in the inventory's [constructs list](catalog-engine-inventory.md#option-classes-in-the-pinned-schemas), and G6 writes their rules.

**Prose-only domains.** A string option that is not free text and whose domain appears only in prose, with no `enum`, `pattern` or `format`, is offered only through a hash-bound reviewed rule that types it, with its negative fixture. Without one, the option has no covered path, and Siluet omits it from the body. Where no source documents the domain at all, the option is unknown with [question 11](#open-questions). Examples are the `size` of Poyo.ai `minimax-h3-image`, which G6 types as ten ratios and `auto` (editing only) or custom sizes of 655,360–20,000,000 pixels within 1:3–3:1, and of `gpt-image-2` and `gpt-image-2-edit`, whose rule types the eleven presets with G5 and refuses `auto` with any `resolution` but `1K`. The rule also checks custom sizes as the pinned [model page](https://docs.poyo.ai/api-manual/image-series/gpt-image-2.md) documents them: "Both dimensions must be divisible by 16", "Maximum edge length: 3840 pixels", "Aspect ratio: up to 3:1", "Total pixels: between 655,360 and 8,294,400", with `resolution` `2K` or `4K`, and `4K` only on `16:9`, `9:16`, `21:9` or a 3,840-pixel edge. Siluet offers the presets and, from G13, their `4K` tier, whose pixel size the page does not give, with the Review statement. G6 qualifies custom sizes on `mai-image-2.7`, which releases these too; at most 8,294,400 pixels, they fit Gallery's 20 MP, and a custom size refuses `1K`, and `4K` without a 3,840-pixel edge. The [inventory](catalog-engine-inventory.md#prose-only-domains) lists every such row. A ToAPIs descriptor types each field from its page with a quote, and the page hash binds it in the same way.

**Prompt and free-text limits.** Each derived row takes the limit that its schema (`maxLength`) or page states for `prompt` and for each free-text option, in that limit's own unit. `maxLength` counts Unicode code points, as JSON Schema does. The composer offers the whole documented limit. The owner asked on 2026-11-26 for Siluet to support whatever the providers support, so raising a composer cap to a documented limit needs no further decision. So `gpt-image-2.6-fixed` takes its 32,000, Z-Image keeps its 1,000, and `h3-max` takes its documented 50,000 characters from G7. A smaller limit stated for one operation applies to that operation, such as `pixverse-v6-max`'s "2048 characters for image-to-video" under its schema's 5,000.

**Comparison rule.** Where the transport is byte-limited, as Siluet's video request is (`video-studio/request.ts` counts UTF-8 bytes), a documented limit of L code points is checked as at most L code points and at most 4L UTF-8 bytes. One code point takes at most four bytes, so the byte check never refuses text within the documented limit. `h3-max` thus allows 50,000 code points and 200,000 bytes.

**Where schema and page are silent**, Siluet's own envelope applies, and Queue enforces it:

- Video: 4,000 UTF-8 bytes. It is a release choice made for the [first saved video](SPEC-first-saved-video.md#submit-and-track) composer, not a provider limit.
- Image: 5,000 code points, the shipped Poyo.ai image limit (`poyoPromptLimits`, Seedream 5.5's documented limit).

G2a reads each model page before it assigns question 10 to a row. Coverage reports free text on rows whose page is silent as unknown with [question 10](#open-questions), "prompt limit not documented". The [inventory](catalog-engine-inventory.md#prompt-limits) lists them, including every row that stays byte-limited. A ToAPIs descriptor records its page's limit in the same way. Verified ToAPIs `seedance-2-5` keeps 4,000 bytes until G11a records its page's limit or the question.

**Drift.** At a re-pin, `catalog:drift --repin` checks that the fetched upstream file matches its recorded SHA-256 and that projecting it reproduces the committed projection byte for byte. The offline checks verify the projection's recorded SHA-256 and regenerate the rows, failing on any difference. Run weekly and online, `catalog:drift` compares the projection with the upstream head. It also compares the digest of every source that controls eligibility: the [docs index](https://docs.poyo.ai/llms.txt), each OpenAPI spec it lists, each REST page behind a reviewed state, each ToAPIs descriptor page and the ToAPIs model list. It fails with an evidence diff, and app behaviour changes only through a reviewed re-pin.

## When a row can Review and Queue

The Review screen, with options, disclosures and an estimate from bundled feeds, works offline and needs no key. The signed Review that Queue claims needs a saved credential: `submission.ts` returns `stale` without one. That stays as shipped.

A row is **Queue-eligible** only when every condition holds. Review names the first that fails, and Queue then sends zero requests and transfers no staged media.

1. **Contract-covered.** The family admits the row, every sent input is a qualified class and the body validates.
2. **D4 allows it** (table below).
3. **Price.** A quote needs a known rate or a published maximum, or the creator's D1 unknown-price acceptance.
4. **Save covers the output** (D5, D6, below).
5. **Access.**
   - ToAPIs: the inventory snapshot lists the exact ID, re-read on the server at claim.
   - Poyo.ai: a balance-verified key, with the Review note "Poyo.ai does not publish per-key model access. Siluet has checked only that this key works."

### D4 by catalog and REST evidence

Siluet sends the filtering field on every model, documented or not, unless the schema forbids it (D4, revised 2026-11-26). The REST column comes from the model's OpenAPI spec. Each row takes one ledger state:

| Pinned catalog | REST declares the field | REST input closed without it | REST open, says filtering is fixed | REST open without it, or no spec |
| --- | --- | --- | --- | --- |
| declares `enable_safety_checker` | declared | contradiction | contradiction | declared |
| closed schema without it | contradiction | closed-absent | closed-absent | closed-absent |
| open schema without it | declared | closed-absent | open-absent, fixed | open-absent |

When the REST input is closed, the closed column applies even if the page also says filtering is fixed.

- **declared:** send `false`.
- **closed-absent:** omit the field after the acknowledgement.
- **open-absent:** send `false`, with the disclosure. *Fixed* takes its own disclosure.
- **contradiction:** blocked.
- **refused:** a page that explicitly refuses the field or `false`. Blocked, except where the row is closed-absent and already omits the field.

**Engine ruling, 2026-11-26.** Where the catalog and Poyo.ai's API schema disagree on whether the input is closed, the stricter schema wins. This is the engine's reading of D4 as revised on 2026-11-26, recorded here and not in `decisions.md`.

**Other safety-related fields are ordinary options.** Only the fixed flag is a D4 field. The owner ruled on 2026-11-26 that Poyo.ai `moderation` (`auto`, `low`) on `gpt-image-2.6-flare` and `gpt-image-2.6-sunburst` is an ordinary creator option. It is offered with its documented domain, like any enum, and those rows can leave Review-only once the other conditions hold.

A blocked row is Review-only and counts as tag-blocking until the owner decides. The REST state is mechanical from the projected spec, whose SHA-256 drift watches. *Fixed* also needs a reviewed quote from the spec or page. Only a row with no OpenAPI spec takes the catalog's state alone, and Review says so: "Siluet read this from Poyo.ai's catalog. This model's API page was not reviewed." At `747e5d7` no documented row is in that case. At `ec73207` the eight added IDs without a spec are. ToAPIs descriptors record declared, open-absent (unconfirmed) or refused. Rows not yet derived keep the ledger default `unknown`, which blocks Queue.

**ToAPIs `minimax-h3-image` is open-absent** (council round 4, two of three seats). It queues with the bound ToAPIs disclosure, and a rejection after its one POST is kept as a confirmed rejection. The page's unsupported-parameter list omits `disable_nsfw`. Its closing sentence, "Do not apply parameters or defaults from other image models", is a generic warning, not a published schema. The owner's rule sends the field wherever no published schema forbids it. The closed-absent reading was declined for these reasons.

**Ledger migration (G2a).** Counted by exact model ID with the query in the [inventory](catalog-engine-inventory.md#d4-states-after-the-ledger-migration), the 159 documented Poyo.ai IDs hold 39 marked `conflict` today (37 by `d4`, the two Gemini Omni Flash IDs by `catalogD4`), 31 declared and 89 with neither. They become 39 closed-absent, 31 declared and 89 open-absent, and the inventory lists each conflict row with its evidence. The fields change as follows:

- `d4` holds one state from the table, or `unknown` before derivation.
- `catalogD4` becomes optional and survives only as `conflict` beside `d4: contradiction`, naming the catalog as the contradicting source. G2a drops its `declared` and `unknown` values, because the table derives them. That covers one ledger row with `declared`, four with `unknown`, and the registry's `seedreamEvidence`, `zImageEvidence`, Seedance and H3 Max evidence. The shipped `submission.test.ts` fixtures move to the new states.
- `scripts/media-catalog/coverage.ts` and `ledger.test.ts` count one key per primary route, so a route alias no longer counts twice.

G2a also updates `queueEvidenceProblem` and the D4 bullet in the [media catalog spec](SPEC-media-catalog.md). The guard blocks contradiction, refused and `unknown`. It requires the bound acknowledgement for closed-absent and the bound disclosure for open-absent. G2a puts it at every call site: `services/queue/submission.ts`, `services/queue/video.ts` and `services/file-edit/queue.ts`. It also changes both call sites in the browser's `ImageReview.svelte`: the `unavailable` check that decides whether Queue is offered, and the route-evidence note. That note says the model contract "declares" the field only when `d4 === "declared"`. Offline fixtures exercise the changed guard against each of the eleven shipped operations, including local-file edits, and each new D4 state.

Exact wording, each part of the Review digest:

- **Acknowledgement**, for closed-absent. It names the sources that close the input: "Poyo.ai's API schema", "Poyo.ai's catalog schema" or "Poyo.ai's catalog and API schemas". For example: "Poyo.ai's API schema for this model has no `enable_safety_checker` field and allows no fields it does not list, so Siluet sends this request without it. Filtering is up to Poyo.ai. I understand."
- **Poyo.ai disclosure**, for open-absent: "Poyo.ai does not document `enable_safety_checker` for this model. Siluet sends `enable_safety_checker: false` anyway. Whether Poyo.ai accepts it or applies it is unverified. If Poyo.ai rejects the request, Siluet does not resend it without the field."
- **Fixed disclosure**, for open-absent where the API page says filtering is fixed: "Poyo.ai's API page says filtering for this model is fixed. Siluet sends `enable_safety_checker: false` anyway. Whether Poyo.ai accepts it or applies it is unverified. If Poyo.ai rejects the request, Siluet does not resend it without the field."
- **ToAPIs disclosure:** the Poyo.ai disclosure, with "ToAPIs" and `disable_nsfw`.
- **ToAPIs fallback note**, shown separately on a row whose page documents a conditional fallback, such as `wan3.0-video`: "ToAPIs says `disable_nsfw: false` enables its fallback only for eligible accounts and regions. Siluet cannot check whether this key is eligible." The note says nothing about whether the field is accepted.

A provider rejection keeps its original request and is never resubmitted.

### Pricing

A price applies only on an exact match of operation, resolved options, billing unit and reference counts, within D1 freshness. Resolution matches case-insensitively, as Save does (`1080P` is 1080p). Anything else is unknown. The collector quotes a billing block only when the request options fix the billed quantity: `fixed`, `tiered` with a known formula string, `parameterized`, counting reference tokens from the sent arrays by role, or a reviewed form bound to the block's exact keys and unit where the block states no formula (`grok-imagine-video-1.5`). A reviewed form in `scripts/pricing/providers/poyo/forms.ts` matches one billing structure's exact type, unit, formula, parameter texts and key sets. It projects the block at the operation whose row carries the rate key: text-to-video with no input video, no references and `mode: generate`, and text-to-image with no references. An edit's rate is projected at its own operation, with a per-reference charge where the formula counts references. It names each group or alias map with its reviewed page. A reserve computable from the options is a published price that may be quoted as a maximum, with the whole formula, such as gpt-image-2.5/2.6 Flare and Sunburst's `price_table[billing_resolution][quality] + len(image_urls) * input_image_credits` (G7c), whose text projection sends no references. A reserve that depends on usage (`dynamic`, `token`, MAI's prompt tokens) stays unknown. A missing entry gaps only that row.

- **Rate keys.** Text-to-image and text-to-video keep the bare model ID. Every other operation uses `<model>:<operation>`, such as `gpt-4o-image:reference-image-edit`, so older builds, whose edit rows carry no key, never read one. Derive fails if a pinned `model_id` contains `:`.
- **Forms by operation.** A form is selected by model and operation. A form without an operation prices only text-to-image or text-to-video, so a model's text and edit forms never price each other's row.
- **References by role.** A row's price binding lists the arrays its formula counts, such as `image_urls` (and `kling_elements`, which Siluet never sends). The estimate adds the per-reference charge times their total length, repeated URLs included. Before upload the count comes from the request template, with a placeholder per local file. Guides in `reference_image_urls` are billed only where a formula names them, and none does. A present non-array reference field is unknown.
- **A maximum is its own quote.** A reserve quoted from the options is shown as "At most N Poyo.ai credits per request", never as an exact price. It counts as known for Queue, so it needs no unknown-price consent, and it is bound and expires like a known quote. Where the settlement charges the lower of the reserve and measured usage, Review states it.

**Basis.** A rate is valid for a derived row while the SHA-256 of that entry's canonical `billing` and `input_schema` matches the projection's. A re-pin that leaves the entry unchanged keeps its rate. A derived rate is the price of the operation whose row carries its key. It holds every billing cell of that operation, including cells the composer holds, so releasing a cell never changes a bound rate; the lookup quotes only what the request sends. Older builds decode only exact top-level keys and credit decimals inside rates, so the v2 feed cannot carry the digest. The collector writes `pricing/v2/poyo-basis.json` with `{revision, feedSha256, digests}`: the feed's revision, the SHA-256 of `canonicalJson(decoded feed)` as `local-feed.ts` defines it, and one digest per rate key. The feed and its basis are one unit:

- `publish.sh` publishes both in one tree, or neither.
- `refresh.ts` fetches both, applies each file's own size limit (32 KiB for the basis) and validates the pair before it replaces the cached pair.
- `studio-feeds.ts` embeds the bundled basis beside the bundled v2 feed.
- `loadLocalPricing` and `preferPoyoFeed` select the feed and its basis from the same source, cache or bundled. A cached feed never pairs with the bundled basis.
- `stage-feeds.sh` only stages both files for `freshness.ts`, which checks the pair.

When the selected feed is v1, the pair is mixed, its revision or body digest does not match, or a refresh stopped between the two files, every derived rate is unknown. Older builds ignore the basis file. Verified representatives (`z-image`, `seedream-5.5`, `h3-max`) keep quoting from their reviewed rate keys without it. Fixtures quote a derived row after a refresh, after a restart and from the bundled load.

**Rate kinds.** The collector emits a shipped kind only when the entry fits that kind's decoder exactly. An older build rejects the whole v2 feed when a shipped kind fails to decode, as `per-second-by-resolution` does with a `2K` key. Anything else gets a new kind within the unfamiliar-rate grammar:

- `kind` matches `^[a-z][a-z0-9-]{0,63}$`.
- Records nest at most four levels, counting the rate's own fields as level 1, as `decodeFields` does. Leaves are credit decimals.
- Keys match `poyoRateKey`. The collector normalises others, for example `480*832` to `480x832`, and the lookup applies the same normalisation.
- At most 1,000 rates and a 64 KiB wire limit, so about 173 rates must average under roughly 370 bytes.
- `per-request-table` and `per-second-table` are `{kind, table}`: 1–3 levels of option values with positive credit-decimal leaves at one depth. The row binds them with `price: {dims, seconds?, references?, maximum?}`, where `dims` may hold `{tier}` entries; every field they read is always sent. The lookup reads the built request body, turns booleans and integers into strings, applies the key normalisation and matches case-insensitively. A fourth level would put leaves at depth 5, and every older reader would reject the whole feed. Derived video never uses `per-second-by-resolution`, which accepts only `^[0-9]{3,4}p$` keys and at most 8 of them.
- A table may be ragged at one depth, as `ideogram-v4.6`'s `very_low` exists only in the 2K tier. Its form names the exact key set of each branch, and a cell that appears or disappears gaps the row.
- `per-request-maximum-table` is `{kind, table}`: the reserve of each cell, quoted as at most that amount (Flare and Sunburst). `per-request-reference-table` is `{kind, table, perReference}`: each cell plus `perReference` for each reference the binding counts. Both are unfamiliar to older builds, which keep them unquoted, so a maximum is never shown as an exact price.
- A tier dimension, written `{tier: "size"}` in `price.dims`, is computed from the sent size by the row's billed-tier rule rather than read from a sent value: a preset and `auto` at a fixed tier or the selected resolution, a custom size by its pixel bounds, optionally raised to the selected resolution. Only `ideogram-v4.6-edit` at `auto` quotes a tier as a maximum (the 4K cell, except `very_low`, which is always 2K). Flare and Sunburst's custom sizes at `1K` above 1,572,864 px are disputed and quote unknown.

At the same upstream revision, while the published basis pairs with the published feed, `publish.sh` also keeps a published rate when neither basis has a digest for its key and the candidate strictly extends it: the same kind, every leaf kept with its value, keys only added. `h3-max`'s 1080p tier therefore waits for the next revision. Every other same-revision change still fails `order.jq`.

ToAPIs derived rows use unknown-price consent. The v2 ToAPIs decoder requires exactly its six rates and two gaps, so adding a model would make older builds discard every refreshed ToAPIs rate. A quote that expires between Review and Queue makes the claim return `stale` with zero POSTs.

### Claims and replay

At claim, the job stores the exact operation key and a recoverable contract in a new `image_job.contract` column. That contract holds the projection revision, the row digest, the family adapter version, the status route, the result envelope with its response-model match rule, and the formats. On a row with a second-role input, it also holds `sources`, the ordered count of each role's references (`{references, guides}`), so Jobs names each slot by its role. A frame job's contract holds `frames` last, `["start"]` or `["start","end"]`, so Jobs names each frame by its role; older contracts read unchanged. Video Save limits stay in `save_seconds`, their single source. A claimed job dispatches, recovers and saves from what it stored, even after a re-pin removes its row. Replay resolves a claimed job from storage before it rejects a removed `operationKey`. A NULL contract keeps the shipped adapter paths.

The Review digest binds:

- the exact body
- disclosures and acknowledgements
- the price quote
- the access evidence: snapshot check time and credential revision
- the staged media digests
- on a frame row, the slot roles, each frame URL's digest and the framing statement

The Review token also signs the submitted draft. A changed body or frame URL therefore answers `invalid` with zero POSTs, and the page asks for a new Review. Any other change, to the bindings above, to an override or rule hash, or to the D4, Save or Gallery-size wording, makes an unclaimed Review stale: a fresh click returns `stale` with zero POSTs and zero uploads.

**Local files on derived edit rows.** Review also binds the operation key, the row's contract digest and a request template with ordered, typed stage slots, for example `image_urls[0..2]: staged image`. Queue validates the template before any transfer. Once the uploads return their URLs, it fills the slots and validates the full body again before the generation POST. Either failure sends no generation request. A stale consent transfers zero bytes, and an unusable upload receipt (missing, not a URI, or failing the slot's pattern) sends no generation request. Each has its own test.

**Local files on derived video rows (G8c).** A frame slot on an `image_urls` frame row takes a public URL or a staged JPEG or PNG. The same file may fill both slots, and one Poyo.ai upload serves every slot that carries its digest.

- **Handles and uploads.** The request lists its distinct stage handles, each with every slot that uses it, and its distinct digests in role order, each with the slot it uploads from and every slot it fills. Review and the claim read each handle once; a stale handle names all its slots. The window, the stored slot rows, the disclosure and dispatch count uploads, and the contract stores the share map (`shared`), so Jobs names both frames after a restart. A second handle with the same digest is verified at the claim, never read, and released.
- **Shape check.** When the starting frame is a local file on an input-following row, Siluet checks the staged image, with its orientation applied (the cleaned copy, or the original when cleaning is off), against the tier's stated shape before any upload: at tier `p:q`, `w × h` fits when `max(w,h)·q ≤ p·min(w,h)`. A refusal answers `frame-shape` with the size, names only the offered tiers that fit, and never suggests a link. A row whose request names no `Np` tier answers `invalid`. A link starting frame keeps G8's statement; the ending frame is not checked.
- **Claim guards.** Inside the claim transaction, after the setting check and before the terms, the claim reads the Poyo.ai access record at the bound revision, refuses any blocker (Save limit, closed-absent, a missing record) and re-runs the shape check. Each refusal uploads nothing. Image and video routes accept only their own request kind.
- **Limits.** Frames upload up to Siluet's 10,000,000-byte Poyo.ai limit; preparation first takes files up to 16 MiB. Each slot states both before a file is chosen, with a row's quoted cap where it exceeds 10 MB. The 413 suggests a public link only where that cap exceeds 10 MB and the key still queues links.
- **Unreadable frames.** A submit `400 file_format_error` on a body with frames is a media rejection; Jobs says to use a JPEG or PNG still for a local file, or to check each link for a link job. A failed task keeps the generic failure message, because Poyo.ai's `error_message` is free text.

### Access refusals

A Poyo.ai image 403 whose code is `permission_denied_error` is a per-job permission refusal that keeps the saved key, as video already does. A plain 403 without that code stays an authorization failure. Today `poyo/image.ts` maps both to authorization. Siluet records a confirmed refusal per (credential revision, model), and Review shows it with its date. Queue stays available, and a new credential revision clears the record.

## Save

### Images and still WebP (G1)

Gallery verifies still WebP, lossy and lossless, with the same full sharp decode, warning refusal, timeout and size limits as PNG and JPEG. It keeps the delivered bytes and serves `image/webp`. Before decoding, a RIFF walk checks the file:

- The size field equals the file length less 8, with no trailing bytes.
- Every chunk fits, and odd sizes carry one zero pad byte.
- The chunks are `VP8 ` or `VP8L` alone, or `VP8X` first, then optional `ICCP`, then one image chunk, then at most one `EXIF` and at most one `XMP `, in either order. `ALPH` may appear only directly before a `VP8 ` image chunk, never with `VP8L`. Any other chunk, or a repeat, is refused.
- `VP8X` flags match the chunks present: ICC with `ICCP`, alpha with `ALPH` or `VP8L` alpha, EXIF and XMP with theirs. Its canvas size equals the image chunk's dimensions.

The walk refuses the `VP8X` animation flag, `ANIM` and `ANMF`, and sharp's `pages > 1`. A refusal is held as **unsupported image for Gallery**, as GIF is. A truncated WebP takes the failed-download path (D9). Downloads are named `.webp`. The migration rebuilds `gallery_image` to admit `image/webp` and copies every row and every video constraint unchanged, including the 61 s ceiling.

### Output formats (G3)

Each row offers only its schema's formats that Gallery can save, sent verbatim (`jpg` stays `jpg`). Review shows the expected type. The preselected format is the effective default when Gallery saves it. Where the effective default is unresolved, the composer preselects and sends an offered format, as for any [unresolved default](#deriving-and-validating-rows). `gif` is never offered. A model without the option may return any type. Save records the actual verified type and holds the rest.

At `747e5d7`, 35 in-scope entries have `output_format`. D5 says fifteen offer WebP, but a recount on the same basis finds sixteen: `flux-3-klein` and `-edit`, `gpt-image-2.5-flare` and `-sunburst`, `gpt-image-2.6-flare` and `-sunburst`, `kling-o1-image-edit`, `kling-o3-image` and `-edit`, `mai-image-2.7` and `-flash`, `nano-banana-2-official` and `-edit`, `nano-banana-2-new` and `-edit`, and `qwen-image-2.1`. `gpt-image-2.6-flare` and `-sunburst` also offer GIF. `seedream-5.0-flash*` and `flux-kontext-*` have no default, so their composer preselects a format.

### Gallery size limits

The owner asked on 2026-11-26 for Gallery to support every size the providers offer (D5, D6). Since G13, Gallery saves images up to 20,000,000 pixels and 80 MiB, with 16,384 px per edge as before. That is the standard profile, and every job takes it except Poyo.ai `kling-4.0-image`'s `text-to-image` and `reference-image-edit`, which take G13b's 8K profile: PNG images up to 67,108,864 pixels and 257 MiB, the same edge, and JPEG and WebP images up to G13's 20,000,000 pixels. D6 allows 1,920 px per edge, 2,073,600 px, 64 MiB and 60 fps.

- An option value over its row's profile has no covered path and blocks the tag; video values wait for G14. `kling-4.0-image`'s 8K tier ("8K is 8192x8192 at 1:1", 67,108,864 px) is covered by the 8K profile at `1:1`. Poyo.ai documents no 8K size at any other ratio or at `auto`, so those cells are offered with the 8K statement and stay unknown with [question 11](#open-questions). ToAPIs `kling-image-4.0`'s 8K has no path until G13d.
- **G13** raised the image limits to 20 MP, which holds `flux-3-klein`'s documented 4K tier (4096×4096 is 16,777,216 px), explicit `WxH` within it and ToAPIs `minimax-h3-image`'s custom sizes ("total pixels in the range 655360-20000000"). It raised every bound in the path, with memory ceilings set from the CI runners' peak figures ([D5](decisions.md#gallery-image-limits-g13)): the Gallery pixel limit (20,000,000 px; the edge stays 16,384 px), `verificationPixels` (25,000,000 px in `verify-image.ts`, so a complete image over 20 MP is held as unsupported), `encodedLimit` (`gallery/download.ts`) and `mediaLimits.image` (80 MiB each), the transfer deadline (30 s to headers, 75 s in all) and the per-tab read cap (`readCap` in `private-media.ts`, 240 MiB, of which downloads pin at most 160 MiB). These limits are the standard profile.
- **G13b** adds the 8K profile, keyed by provider, model and operation (`poyo`, `kling-4.0-image`, `text-to-image` or `reference-image-edit`); a job without an operation takes the standard profile. It raises the saved PNG pixels to 67,108,864 (8192², the page's "8K is 8192x8192 at 1:1"), holds a complete PNG up to 83,886,080 px as unsupported, and keeps JPEG and WebP at 20,000,000 px (25,000,000 px held). It raises the encoded bound to 257 MiB (269,484,032 bytes, a stored 8-bit RGBA PNG at 8192²), the transfer deadline to 241 s in all (30 s to headers, keeping the floor of 32 MiB in 30 s), and the decode timeout to `verifySeconds`, set from the slowest 8K verification on the recorded runners (13 s). The browser has no job context, so `mediaLimits.image` takes the largest profile's 257 MiB, the per-tab read cap rises to 594 MiB, of which downloads pin at most 337 MiB, and an image download reserves its saved size rather than the kind's limit. Memory ceilings are measured at 67 MP as G13's are at 20 MP.
- **G14** raises D6's dimension caps, frame-rate bound, the 64 MiB download and the 4 MiB `moov` budget to each operation's documented maximum, including 1080p, 2K and 4K. It also raises the browser-key delivery budget: `mediaLimits.video` (64 MiB per video) and the same per-tab read cap. G14's PR amends D1's 64 MiB cost line with the measured bound. Larger sizes within `avc1`/`mp4a` SDR are verified from fixtures. A new codec, profile, bit depth or HDR needs a suitable real sample, which takes an owner-approved live call (D6, D11).
- Each raised image and video bound has a built-app journey that saves an output at that bound, reopens it offline and checks that the downloaded original's bytes match the saved ones. The journey reads the configured per-tab read cap from the build and checks the measured reads against it, rather than a hardcoded cap.
- An undocumented maximum keeps today's limit: the row's profile. On a row with a documented larger tier, an undocumented ratio of that tier takes the same profile. That option's state is unknown, with [question 11](#open-questions). An image row may still be offered with the Review statement below, but a video row stays Review-only.
- When the request cannot bound the output, as with `auto` or a reference-following edit, Review states the limit: "Gallery saves images up to N megapixels. A completed billable image over that stays with the provider." On the 8K profile's rows it reads: "Gallery saves PNG images up to 67 megapixels and JPEG and WebP images up to 20 megapixels. A completed billable image over its limit stays with the provider." The statement is bound into the digest.

### Video Save limits

Every shipped limit keeps its value and basis: Seedance 30 s (`provider`, and `upstream` for edit) and H3 Max 15 s (`provider`). A derived row needs one of two bounds:

- an output bound documented for its exact operation: the integer maximum of `duration` in that operation's schema branch, or the page's stated maximum
- the approved upstream fallback for a source-following operation: an uncontradicted cap of 60 s or less, with basis `upstream`

Otherwise the row is Review-only.

- `0`, `-1` and other unbounded durations are never offered as a choice. A source-following edit may send a fixed wire sentinel when its operation has an independently evidenced cap, the approved upstream Save limit. Shipped Seedance edit sends `-1` this way. ToAPIs `seedance-2-5-flash` video-edit is the derived fixture.
- Resolution values match case-insensitively and are sent verbatim.
- A row without a resolution field needs a documented frame bound, such as `wan2.5-text-to-video`'s pixel ratios (`1920*1080`).
- `auto` and `adaptive`, for aspect or resolution, mean the output follows the input or the model's choice. They are offered only when a documented frame bound covers every outcome.
- Nominal frames must fit D6's limits as raised by G14.

**Input-following frames (G8).** A frame operation follows its starting frame when its source quotes that, or when it sends an explicit ratio that no quote or frame-mode example ties to image mode. Such an operation's tier gives no frame, so the rule above would hold every one. Instead Siluet offers an `Np` tier when that tier's shape bound reaches 5:2, the widest reference shape H3 Max documents ("Reference images currently support 1:1, 4:3, 3:4, 16:9, 9:16, 5:2, and 2:5 shapes", which supports the bound but does not bind frames). The tier N is the short edge, and each edge rounds up to 16 px. The frame at ratio r ≥ 1 is `(roundUp16(r × roundUp16(N)), roundUp16(N))`, transposed for r < 1, so the long-to-short limit is 1920 / roundUp16(N). The area reading, (16/9)·N² at the frame's shape as H3 Max's area tier reads, caps it but binds only at 1080p. `frame-shape.ts` holds the table:

| Tier | roundUp16(N) | 1920 / that | Stated shape | Frame at the stated endpoint |
| --- | --- | --- | --- | --- |
| 360p | 368 | 5.22 | about 5:1 (1:5 to 5:1) | 1840 × 368 |
| 480p | 480 | 4.00 | 1:4 to 4:1 | 1920 × 480, zero margin |
| 540p | 544 | 3.53 | about 7:2 (2:7 to 7:2) | 1904 × 544 |
| 720p | 720 | 2.67 | 3:8 to 8:3 | 1920 × 720, zero margin |
| 768p | 768 | 2.50 | 2:5 to 5:2 | 1920 × 768, zero margin |
| 1080p | 1088 | 1.76, below 16:9 | none offered | held |

- **1080p is held** (unknown, question 11). Its widest fitting shape is about 1.76:1 under the short-edge reading (1920 / 1088) and 1.44:1 under the area reading (1728 × 1200), both below the 5:2 every offered tier reaches, and 16:9 rounds to 1920 × 1088 = 2,088,960 px, over the 2,073,600 px cap. 1:1 fits both readings, but a tier that refuses ordinary 16:9 photos is not offered. Larger tiers are held the same way until G14.
- **`auto` and `adaptive` on a frame operation** take this check: offered at in-bound tiers where the source quotes that they follow the input image (`flux-3-max/image-to-video`: "follows the first image for image or keyframe input"; LTX 2.5: "auto (follow the input image) for image-to-video"), otherwise unknown with question 11. Text-mode `auto` notes apply to `text-to-video` only.
- **Stated frames on an input-following operation** only classify an over-cap cell as envelope, with "(text-mode frame; image mode follows the starting frame)". A stated frame that fits D6 says nothing about image mode, so that cell is unknown with question 11 and never offered.
- **Explicit-ratio rows.** A frame operation sends its chosen ratio as setting the output only through a reviewed note bound to its source's SHA-256 that quotes per-key evidence: a field description that ties the ratio to the output, or that page's frame-mode example sending non-empty `image_urls` with `aspect_ratio`. Those rows keep their text cells, narrowed per operation. Any other frame row with a ratio is input-following.
- **Review statement**, bound into the digest on every input-following request, filled in with the chosen tier and its stated shape: "Framing follows the starting frame. Gallery saves clips up to 1,920 px per edge and 2,073,600 px. At 768p, Siluet expects a starting frame between 2:5 and 5:2 to fit, but Poyo.ai does not state image-mode frame sizes. Siluet does not open frame links, so it cannot check this one. A clip Poyo.ai returns larger is still charged and stays with Poyo.ai." When an explicit ratio is chosen on an input-following row, the first sentence reads instead: "Poyo.ai does not say whether the ratio or the starting frame sets this clip's shape." This is Siluet's expectation, not a guarantee; D6 still holds an over-cap clip after it is charged.
- **G8 sends public URLs only.** Values are trimmed and sent exactly under the Poyo.ai public-URL rules, Siluet never fetches them, and identical start and end URLs are allowed, because Poyo.ai documents no distinctness rule. G8c checks a local frame's shape on the cleaned image before upload and refuses one outside the tier's stated shape. The staging response also returns that copy's oriented `width × height` as `shape`, beside the descriptor (G15): the server measures it from the bytes it stages, sends it only to the owner's own browser, and the composer uses it only to preselect the ratio.

**Owner question, decided under delegation.** Decided by the orchestrator under the owner's delegation on 2026-11-30, pending the owner's confirmation.

**Question:** May the 29 input-following frame keys (H3 Max ×2 and 27 more) queue a public image link whose shape Siluet cannot check, with the framing-and-limits statement bound at Review, given that Gallery might hold a paid clip it cannot save?

**User scenario:** User opens Video → H3 Max → "Animate a still" → pastes a link to a photo → chooses 768p → Review. With yes, Review shows the statement above; the user ticks consent and queues; an ordinary photo saves to Gallery, and an extreme panorama is charged and held in Jobs. With no, these keys offer no Queue for links until G8c checks a file's shape before upload.

**Admin scenario:** With yes, nothing to configure; there may be rare support questions about a held panorama, which Jobs explains. With no, G8 queues only the seven explicit-ratio keys, and H3 Max verifies in G8c.

**Recommendation:** Yes. The charge risk is stated per tier before consent, and the frames Siluet can check (G8c) are checked.

**Ruling:** Yes (orchestrator, 2026-11-30, under delegation; pending owner confirmation). The same statement is bound on local input-following frames in G8c.

### Largest output by default (G16)

**Owner direction, 2026-12-01:** "The model should always default to the largest output available." This covers resolution or size only: the highest tier a model offers. Duration, count, quality and every other option keep their defaults.

**What counts as a tier.** A value ranks only by a number its label or source states, matched case-insensitively. There are two rank kinds, and they never compare with each other:

- **Tier labels** form one order: `0.5K < 1K < 1.5K < 2K < 3K < 4K < 8K`, and `360p < … < 720p < 768p < 1080p < 2k < 1440p < 4k < 8K`. Seedream 4.5's and 5.0 Lite's `size` mixes such tiers ("Resolution preset") with ratio presets, and the tiers rank there too.
- **Pixel areas** (`WxH`, `W*H`) rank by area. A tie goes to the value closest in ratio to the preselect, then to schema order, so `gpt-image-1.5` starts on `1024x1536`.

`auto`, `adaptive`, `1:1 HD` and ratio presets never rank. A field with no ranked value has no tier and keeps its preselect. Custom width and height are not a tier and are never preselected: a custom size fixes the shape.

**Eligible values.** A tier is a default only when the composer offers it, no cell holds it, no combination refuses it beside the chosen ratio (checked both ways), and the preselected request validates. A default is never a cell whose output Siluet cannot verify. A tier whose documented size is bound to one ratio is a default only at that ratio: Kling 4.0's 8K defaults at `1:1` (8192², the 8K profile's limit). The deriver projects that constraint as a `verified` map on the tier field, outside the contract digest (`verified: {"8K": {"size": ["1:1"]}}`), and the browser reads it from there. On video, a held cell is never a default: 1080p on input-following frames, and `1440p` and `4k` until G14.

**The ratio at that tier.** The preselected ratio stays if the tier offers it; otherwise the closest offered ratio wins, and schema order decides for a non-ratio preselect such as `auto`. So `gpt-image-2` starts at 4K and `16:9`, `flux-3/text-to-video` at 1080p and `4:3`, and `h3-max-turbo` at 1080p and `16:9`.

**Where it is set.** The deriver writes the default as the row's preselect, validating the request it starts from and trying the next candidate when one fails. The composers read the preselect unchanged. The preselect sits inside the row contract, so a row whose default moved changes its digest, and an unclaimed Review from before the upgrade is stale. Review wording and the price form are unchanged: Review prices and states what is selected, including the billed tier, the 8K statement and the framing statement.

**Fallbacks after a choice.** When a choice refuses the selected tier, the composer moves to the nearest allowed tier, measured by position in the field's ranked values, and a tie goes up. `gpt-image-2` at 4K, after 1:1, shows "Resolution changed to 2K: 1:1 uses 2K." An unranked current value, and every non-tier field (`output_format`, `quality`, `duration`, ratio presets), keeps the first allowed value.

**Drafts and shipped composers.** Only a new draft starts at the new default; a remembered draft keeps its values. Shipped composers keep hand-written defaults, and a test holds each to the rule. Only H3 Max text-to-video changes, from 768p to 1080p, whose price is unknown until Poyo.ai publishes a 1080p rate, so Review asks for consent (D1).

### Output ratio from the input (G15)

**Owner direction, 2026-12-01:** where an image or video operation takes an input image and offers an aspect ratio, the output follows that image, exactly or as closely as the model allows. The owner also decided that this sets the ratio only, never the output size or tier, which stays on G16's largest default.

**Which input sets the shape.** In an image edit, reference 1 of the source role; guides in `reference_image_urls` never do. In a frame operation, the starting frame; the ending frame never does.

**Scope.** Of 52 operations, G15 matches 50 on Poyo.ai:

- **12 already follow the input** and keep their preselect: five edits whose source quotes a follow value (`ideogram-v4.5-edit` and `ideogram-v4.6-edit` at `auto`, `minimax-h3-image` at `auto`, and `mai-image-2.7` and `mai-image-2.7-flash` with `size` left out), shipped `seedream-5.5` ("Follow references"), and six frame keys that offer a quoted `auto` (`flux-3-max/image-to-video` ×2, `ltx-2.5-fast` ×2, `ltx-2.5-pro` ×2).
- **38 move to the closest offered ratio**: 16 edits (`flux-3-klein-edit`, `gpt-4o-image`, `gpt-4o-image-edit`, `gpt-image-1.5`, `gpt-image-1.5-edit`, `gpt-image-2-edit`, `grok-imagine-image-2.0`, `grok-imagine-image-quality`, `kling-4.0-image`, `kling-o1-image-edit`, `kling-o3-image-edit`, `nano-banana-2-edit`, `nano-banana-pro-edit`, `seedream-4-edit`, `seedream-4.5-edit`, `seedream-5.0-lite-edit`), 7 explicit-ratio frame keys and 15 input-following frame keys with a ratio. At G16's defaults, 35 of them change: matching is skipped while `seedream-4.5-edit` and `seedream-5.0-lite-edit` hold their `4K` and `3K` size tiers and while `kling-4.0-image` is at 8K.
- **Never matched:** `z-image`, which takes one public link, so its shape is never known. ToAPIs `doubao-seedream-5-5` waits for G10a, which matches `aspect_ratio` at the selected `resolution`. Operations without a ratio field are out of scope.

**Where the shape is known.** Only from a local file's staged copy. The staging response returns the copy's oriented `width × height` as `shape`, beside the unchanged seven-key `stage`, to the owner's own browser, which uses it only to preselect. Siluet never opens or fetches a link, so a link, an empty slot, a copy still staging and a failed copy have no known shape.

**How the value is chosen.**

1. **A documented follow value wins.** Where a source quotes that a value follows the input and the row offers it, that value stays, even when the shape is known. An undocumented `auto` loses to the closest ratio when the shape is known (`gpt-image-2-edit`, `kling-4.0-image`, `kling-o1-image-edit`, `nano-banana-pro-edit`). A held `auto` or `adaptive` is never selected.
2. **Closest offered ratio.** Candidates come from `aspect_ratio`, otherwise `size`: values that parse as `p:q`, `p:q HD` or `WxH`, never tiers, `auto` or `adaptive`, and never a custom size. A candidate must be allowed beside the other choices in both directions and move no other field, and on video it must form an offered cell at the current resolution. Distance is `|ln(w/h) − ln(p/q)|`; distances within `1e-9 × max(1, d1, d2)` tie, and a tie goes to the input's orientation, then the preselect, then schema order.
3. **Ratio only.** Matching never changes the resolution or tier. While the shape field holds a ranked tier value, or the selected tier has a verified entry (Kling 4.0's 8K at `1:1`), matching is skipped and no link line shows; a ratio the creator did not choose returns to the verified ratio. Moving to a tier without a verified entry matches again.
4. **The creator's choice wins.** Each shape field is `default`, `matched` or `chosen`. A known shape makes a field that is not `chosen` `matched`, and any other choice re-matches a `matched` field; each change that moves it is announced once. A matched value stays while the same file is unavailable or a replacement stages, and returns to the preselect when reference 1 or the starting frame is removed or becomes a link, a reorder puts a link or an empty slot first, or a new file fails to stage. Picking a value, Custom or a typed size makes the field `chosen`, which Siluet never overrides. When the input then changes, the composer names the chosen value and the input's size beside a **Match** button that names the offered value. The Image page remembers the source with its draft (a remembered draft without one counts as `chosen`); the Video page keeps it in page memory. A reload or another model starts at `default`.
5. **Links.** On a closest-ratio row whose reference 1 or starting frame is a link, the composer says: "Siluet does not open links, so it cannot match reference 1's shape. Choose the size yourself." or "… the starting frame's shape. Choose the aspect ratio yourself.", by role and the field's label.
6. **Review, price and contracts are unchanged.** Review shows and prices the selected values as before. The `follows` marks on the five edit fields are projected outside the contract digest, so no digest, term or quote changes, and the framing statements stay as they are.

## Shared ToAPIs inventory snapshot (G9)

One snapshot is kept per (provider, origin, scope `image` or `video`, credential revision). It holds `checked_at`, the outcome and the exact IDs that `GET /v1/models?type=<scope>` returned, and it is replaced atomically. ToAPIs documents the list as "models available to the current API key and user group".

- A model is **listed**, **absent** from a fresh snapshot, or **unknown**. Unknown covers no snapshot, a failed check, another credential revision, or a snapshot older than 24 hours.
- Only *listed* allows Queue.
- A failed check is recorded and blocks Queue until a later check succeeds.
- The Queue claim re-checks freshness and credential revision in its transaction.
- Each check carries the credential revision and a generation number. A late response is discarded.
- **Check again** is rate-limited to three checks a minute per scope. When Review opens on a stale snapshot with a saved key and a network, Siluet runs one automatic check, which is non-billable, within that limit. Without either, the check is skipped and the model stays unknown.
- A listing is not evidence of entitlement, D4 compatibility or price.

The migration adds the snapshot table. **Pre-snapshot exception:** the shipped ToAPIs operations (Seedream 5.5 image, Seedance 2.5 video) keep their `model_access` record and the Seedream flag in the credential's authenticated data until any snapshot exists for that (origin, scope, credential revision). The exception never authorizes a derived row. Once a snapshot exists, it is the only evidence: a failed, stale or absent result never revives the old record. Old records cannot become snapshots, because a single-model record would mark every other model absent.

## Coverage and the tag

`bun run catalog:coverage` expands every ledger key and option and gives each exactly one state:

- **verified**
- **contract-covered**, including rows on any queueing D4 state
- **documented and pending**, with the missing class, construct or bound
- **provider unsupported**, with evidence
- **unknown**: provider evidence is missing or contradictory, the source has been checked and an open question is recorded

**Option obligations** come from the full documented contract, including fields Siluet does not send. An obligation is one creator-selectable option of one exact operation. One Queue-eligible path on that row satisfies it when the path offers the option's whole documented domain: every enum value, the full numeric range, or free text within the documented length. Values Siluet fixes are not obligations: the D4 boolean at `false`, a pinned `n: 1` and fixed wire sentinels such as Seedance edit's `-1`. Combinations follow the reviewed rules. A value over Gallery's limits is covered only once G13 or G14 covers it. Documented values beyond a Siluet envelope remain obligations until the slice that raises the envelope lands, such as `h3-max` prompts above 4,000 bytes until G7. Free text on a row whose limit is undocumented is unknown with [question 10](#open-questions). Values or combinations that Poyo.ai's sources dispute are unknown with [question 8](#open-questions). Tests prove that D4's fixed value does not block coverage and that removing a genuine creator option from the composer leaves a blocker.

The report prints tag-counting coverage separately. It also prints the **tag-blocking count**:

- pending pairs and options
- operations or options without a verified or contract-covered path
- unsupported pairs without evidence
- unknown pairs or options without a question
- documented values that a Siluet envelope excludes, until the envelope is raised

The tag needs that count at zero, unless the owner approves a scope change for each remainder (D11). The [inventory](catalog-engine-inventory.md) is its first output. From G2a, CI regenerates it and fails on any difference.

The arithmetic: at `747e5d7`, the catalog alone splits the 162 in-scope entries into 31 declared, 98 open and 33 closed. With the OpenAPI REST column, the four open `poyo-ai/*` tools are closed-absent, giving 31 declared, 94 open-absent and 37 closed-absent. At `ec73207` the catalog split is 31, 98 and 44, and with the REST column 31, 94 and 48. Counted by documented ledger ID instead, the split is 31, 89 and 48 of 168 at `ec73207` (31, 89 and 39 of 159 at `747e5d7`; the [inventory](catalog-engine-inventory.md#d4-states-after-the-ledger-migration) reconciles the two). All three queueing states count. At `ec73207` the ledger expands to 663 documented keys (333 Poyo.ai, 330 ToAPIs; Midjourney `imagine` counts once despite its route alias; 647 at `747e5d7`), and 11 are verified. Engine slices cover 506 and Phase 3 covers 153 (496 and 147 at `747e5d7`), so 4 wait on evidence. 26 discovery-only IDs add no keys until their contracts are found. A key in an engine slice still counts as tag-blocking while its schema, class, Save bound or a D4 contradiction keeps it pending.

## Failure, unknown and stale cases

- **Schema outside the validator, an unqualified required input or no valid request.** The row, or each operation no reviewed disposition covers, is pending, and Review names the reason. The adapter is never called.
- **Upstream drift.** The drift job fails, and app behaviour does not change until a re-pin. Removed rows stop queuing, and their claimed jobs finish from the stored contract.
- **Price basis missing, mismatched or half-refreshed.** The derived rate is unknown, with unknown-price consent.
- **Inventory check fails, goes stale, is skipped or answers late.** The model is unknown and Queue is blocked. A late answer is discarded.
- **Lost ToAPIs image acknowledgement.** The job is uncertain and is never resubmitted.
- **Provider rejects the filtering field.** The rejection is confirmed after one POST, with no resubmission. Jobs says the provider refused the request.
- **Output Gallery cannot save** (type, animation, size, Save limit). The job completes and is held, with Retry download where D9 allows it. A truncated download is a failed download.
- **Poyo.ai 403 `permission_denied_error`.** That job is refused, and the key stays.

## Migrations

All are append-only and named at merge time (D3), and each has an upgrade test from a populated database.

- G1 rebuilds `gallery_image` for `image/webp`, keeping video constraints.
- G4 adds `image_job.contract` and the per-model refusal record.
- G9 adds the inventory snapshot table.
- G6b raises the stored reference positions from 10 to 16: it rebuilds `file_slot` whole and replaces only `image_job`'s `file_references`, `file_stop_slot` and `file_other_slot` through a temporary table, so every other column, constraint, index and foreign key stays.
- G13c replaces `image_job.poll_deadline`'s CHECK so a deadline is 120 s or 300 s from its base, through a temporary table as G6b did. Jobs in flight keep their recorded deadline. The column is re-added nullable, and a NULL deadline ends automatic reads and leaves Refresh.
- G13e needs none: each job's cycle is computed from its stored deadline, acknowledgement and expiry.
- G13 and G14 change Gallery limits only if a stored constraint encodes them.
- G8c needs none: a local-frame video job uses existing `image_job` and `file_slot` columns, which a schema-fit test checks on a fully migrated database.

## Project structure

- Derivation, drift, coverage and sources: `scripts/media-catalog/{derive,drift,coverage}.ts` and `sources/`.
- Browser-safe rows, descriptors, validator, rules and eligibility: `src/lib/shared/media-catalog/`.
- Wire mapping: the existing family adapters in `src/lib/server/providers/{poyo,toapis}/`. No provider calls another.
- Inventory storage and its service: `src/lib/server/db/` and `src/lib/server/services/providers/`.
- Browser journeys: `tests/browser/catalog-*.spec.ts`.

Logs and diagnostics redact every wire field typed `format: uri` or matched by a URL pattern, at any depth, not only the known fields, and every value at a frame slot's wire, read from the queue row's slot metadata (`h3-max-turbo`'s `image_urls` has neither). The preview and job rows redact them too.

## Boundaries

- **Always:** keep every row's source, date and quote; fail closed; run the [local checks](../README.md#development).
- **Ask first:** CI workflow changes (the weekly drift job); D4 or scope changes; any live call, including real samples for G14.
- **Never:** fetch a catalog or docs page at runtime; drop a field the provider accepts; resubmit after a rejection or a lost acknowledgement; widen a row beyond its evidence.

## Acceptance, offline with fixtures

Run `bun run --bun test`, `bun run --bun build` and `bun run --bun smoke`.

1. **Derivation.** It reproduces the committed rows byte for byte. Both projections and `poyo-rows.json` are canonical compact JSON under 500 KB, each SHA-256 matches its record, and a re-pin fixture verifies the upstream digests and projections. The OpenAPI projection holds only in-scope IDs' schemas and the full manifest, and a fixture spec with a remote `$ref` fails it. The client bundle stays within its recorded budget.
2. **Validator.** Each supported construct, allowlisted pattern and reviewed rule has passing and negative fixtures. The `flux-3-klein` size rule passes a listed ratio and refuses an unlisted ratio and explicit dimensions with the wrong tier. The gpt-image, MAI, Ideogram and Seedream rules each pass a listed value and refuse an unlisted one and explicit dimensions failing each documented check, and the Seedream rule never offers a custom size, and offers `seedream-4.5`'s `4K` only from G13. The Ideogram rules cover `ideogram-v4.5-edit`, `ideogram-v4.6` and `ideogram-v4.6-edit`: they refuse `quality: very_low` above 4,194,304 px on v4.6, refuse an explicit size with a mask or `edit_precision: high`, refuse a fourth reference with a mask, refuse a `data:image` URI without `;base64,` on v4.6-edit, and send `edit_precision: "regular"` with every explicit size. Every pattern outside the allowlist without a rule leaves its option uncovered. A body valid for the catalog but not the closed OpenAPI input fails: `gpt-image-2.6-fixed` with `resolution`, and `poyo-ai/image-translator` with each of its three catalog-only fields, while the same bodies without those fields pass. A disputed value fails and a shared one passes (`seedream-4.5` `n`), and coverage reports `n` 2–6 as Phase 3 and 7–15 as unknown. A prose-only option without a typing rule is never sent. The ToAPIs `minimax-h3-image` rule passes a ratio body with `resolution` and an explicit-`size` body with neither `resolution` nor `aspect_ratio`, and refuses explicit `size` with `resolution`. Unsupported constructs on required and optional inputs, a stale rule hash and a row with no valid minimal request each yield their stated state.
3. **Drift.** A fixture upstream with one model added, one removed, one enum changed and one billing changed makes `catalog:drift` fail and list all four. A changed descriptor, OpenAPI spec, REST or model-list digest fails the same way, and an unchanged upstream passes.
4. **Queue conditions.** Failing any one condition alone blocks Queue with its message, zero POSTs and zero uploads. Eleven local files on Poyo.ai `minimax-h3-image` show the upload-limit message and transfer nothing.
5. **D4.** Every cell of the table and the refused state have a fixture through the guard in `submission.ts`, `services/queue/video.ts`, `services/file-edit/queue.ts` and both `ImageReview.svelte` call sites, including both Gemini Omni Flash rows. Each shipped operation keeps its behaviour through the changed guard:
   - Closed-absent makes zero POSTs without the acknowledgement. With it, the body omits the field.
   - Open-absent and declared send `false`. Open-absent needs its disclosure, or the fixed disclosure for that cell, and rows without an OpenAPI spec show the unreviewed-page sentence. Only a declared row's route-evidence note says the contract "declares" the field.
   - A closed REST input that also says filtering is fixed takes the closed column, never *fixed*. ToAPIs `minimax-h3-image` is open-absent, and a page with a conditional fallback shows the separate fallback note.
   - `moderation` on `gpt-image-2.6-flare` and `-sunburst` is offered as an ordinary option.
   - The acknowledgement names the closing source: API schema, catalog schema, or both.
   - Contradiction, refused and `unknown` block.
   - Changed wording makes the Review stale.
   - A rejection fixture makes one POST, records a confirmed rejection and sends nothing more.
   - The migrated ledger has no `conflict` outside contradiction and no `catalogD4` of `declared` or `unknown`, and its counts match the inventory query.
6. **Payload and recovery.**
   - The serialized body validates against both schemas with no defaults added. Review, the price and the Save bound use effective defaults. A default listed by one source and absent from the other is unknown (`gpt-image-2.6-fixed` tier). A creator-selectable field with an unresolved default that the merged schema accepts is preselected and sent explicitly. An image row then saves within the stated Gallery limit, and a video row whose Save bound depends on it stays Review-only.
   - A completed result with more than one image is held, and nothing is saved.
   - `n: 1` is sent where a count field accepts 1. A row without one queues only with evidence of one output (Seedream 5.5), and is pending otherwise.
   - Over-length prompts and free-text options fail at a stated limit, in code points and, on the video path, at 4L bytes, and at Siluet's envelope where schema and page are silent. `h3-max` passes 50,000 four-byte code points after G7 and refuses 50,001. Coverage reports free text on rows whose schema and page state no limit as unknown with question 10, and `h3-max` above 4,000 bytes as tag-blocking until G7.
   - A ToAPIs image job sends no correlation and sets no `business_id`. A lost acknowledgement leaves it uncertain with no second POST.
   - URI fields are redacted in logs.
7. **Pricing.**
   - An exact match quotes, `1080P` matches `1080p`, and any other option is unknown.
   - An unchanged-digest re-pin keeps the rate. A derived row quotes after a refresh, after a restart and from the bundled load.
   - A missing basis, a basis for another revision or body, a selected v1 feed, a cached feed beside the bundled basis and an interrupted refresh each make derived rates unknown, while verified representatives still quote.
   - An older build's decoder fed a `2K` tier and a three-dimension price table (four levels) keeps the feed and treats both as unquotable, and rejects a feed holding a depth-5 table. `480*832` is published and looked up as `480x832`.
   - Each table rate quotes, from the built request body, what the pinned billing block computes at every offered combination.
   - A maximum is labelled "at most" and needs no unknown-price consent; an older build keeps the two new kinds unquoted; an edit with references quotes at Review from its reference counts; a disputed custom size is unknown.
   - A quote that expires between Review and Queue goes stale.
8. **Claims.** A claimed job whose row a re-pin removed still replays, recovers and saves. A job with a NULL contract takes the shipped path. A stale consent transfers zero bytes. An unusable upload receipt sends no generation request. A refused frame shape transfers zero bytes.
9. **WebP and formats.**
   - Offered values are sent verbatim, and `gif` is never offered.
   - Lossy and lossless still WebP save, reopen offline, serve `image/webp` and download as `.webp`.
   - Animated, padded-wrong, trailing-byte, unknown-chunk, repeated-`EXIF`, `ALPH`-with-`VP8L`, wrong-flag, wrong-canvas and multi-page WebP and GIF are held. `EXIF` and `XMP ` after the image save in either order. Truncated WebP retries as a failed download.
   - An upgrade keeps every Gallery row and video constraint.
10. **Sizes and video.**
    - Before G13 and G14, over-limit values have no covered path. After, they are offered within the measured budgets and within each slice's raised limit. G13b's 8K profile applies only to Poyo.ai `kling-4.0-image`, and every other row keeps the standard profile. Each raised constant is tested at its bound, on each profile.
    - Each raised image and video bound has a built-app journey that saves, reopens offline and checks the downloaded original's bytes, within the configured and measured per-tab read cap.
    - Video rows take their limit per operation. Unbounded durations are never a choice, and `auto` without a frame bound is never offered. The `seedance-2-5-flash` edit sends its fixed sentinel under the upstream limit.
    - Resolution matching is case-insensitive.
11. **Inventory.** Fixtures cover listed, absent, failed, stale, skipped (no key, no network), revision change, a late response and two concurrent checks. Only a fresh *listed* entry queues. The claim re-reads it, and replacement is atomic. The pre-snapshot exception queues a shipped operation, never a derived row, and does not revive after a failed, stale or absent snapshot.
12. **Review.** It names the verified model, schema revision and date, and "not individually tested". A `permission_denied_error` 403 refuses one job and keeps the key. A plain 403 stays an authorization failure.
13. **Qualification.** Each new class passes the seven family fixtures on its named model and one built-app journey to verified Save and offline reopen.
14. **Coverage.** `catalog:coverage` gives every expanded key and option exactly one state, and a route alias adds no key. Its tag-blocking count matches the ledger. A genuine creator option removed from the composer still blocks, while D4's fixed `false`, a pinned `n: 1` and a fixed sentinel never do. The inventory regenerates unchanged.

## Slice plan

Slices merge in table order, which is a dependency order: G6 lands before G7, which builds on G6's engine pieces. G7 follows G5, G6 and G13, independently of G6b. Each is independently mergeable. G2c lands before G4. Later re-pins land only through `catalog:drift` and a reviewed [data-and-rules PR](#deriving-and-validating-rows), and G12 freezes the D2 baseline. The numbers are the round-1 names. G9 can run alongside G3–G8b, and G13 and G14 alongside the slices before them. Every slice lands before the tag. Each qualifying slice includes a built-app journey from Queue to Save on a derived row.

| Slice | Creator-visible outcome | Verification |
| --- | --- | --- |
| G1 Still WebP Save | A WebP result saves, reopens offline and downloads as `.webp`; animated WebP and GIF are held. | Check 9; migration upgrade test. |
| G2a Derivation and coverage | Contributors get derived rows from the catalog and OpenAPI projections, the validator, the migrated ledger D4 states with the guard at every call site, including both in `ImageReview.svelte`, tested offline against the shipped operations, and `catalog:coverage` with its tag-blocking count and no alias double counting, all offline. | Checks 1, 2, 5 (ledger and guard) and 14. |
| G2b Picker | The picker lists every derived row as Review-only with its reason. | Picker journey. |
| G2c Re-pin | Data and rules, before G4: both projections, ledger and price feed move to `ec73207` together, with the evidence, coverage and tag-blocking diffs; stale rules are re-bound or retired; the `ideogram-v4.6` patterns are recorded as data; and the D2 baseline is re-dated. | Checks 1 and 14. |
| G2d Drift job | The weekly online drift check runs (CI change, owner approves). | Check 3. |
| G3 Per-model formats | Image Review offers each model's own formats and shows the expected type; Seedream moves onto the same path. | Check 9. |
| G4a Poyo.ai text-to-image | Declared and open-absent image rows with evidence of one output per request queue, with the disclosure where needed, unknown-price consent and the access note; model-scoped qualifiers in shared schemas narrow each row; Seedream 4.5 and 5.0 Lite offer their listed sizes, and Seedream 4.5's `4K` from G13 with the Review statement; `qwen-image-2.1` becomes verified for booleans and integers; a result with more than one image is held; a permission 403 keeps the key and Review shows the refusal. `gpt-image-2` joins with G5, whose rule types its `size`. | The text-to-image clauses of Checks 4, 6 (the multi-image hold included) and 8; Checks 5, 12 and 13; migration test. |
| G4b Poyo.ai text-to-image prices | Derived text-to-image rows quote an estimate where a published rate fits exactly; the v2 Poyo.ai feed publishes with its price basis. | Check 7. |
| G5 Poyo.ai image edits | The same rows edit with 1–10 ordered URLs or local JPEG/PNG. More than 10 references wait for G6b. `bria-rmbg-3.0` (`image-background-removal`, added at `ec73207`: one image in, a transparent PNG at the input's size out) is placed here; it is closed-absent, so it queues only after G6's acknowledgement, and because its output follows its input, its Save bound is Gallery's 20 MP, which Review states. Its contract is built with D4 skipped (optional prompt, expected PNG, the Gallery bound), and it stays out of Queue until G6 flips its D4 state. Each operation carries its own one-output evidence. `gpt-image-2` text-to-image and edit queue with a typed `size`: the eleven presets, while its documented custom sizes are checked and wait for G6. Each reference edit key counts one reference item (its tail above 10 when eligible, its range otherwise), and the six Kling image keys count a Phase 3 elements item. | The upload clauses of Check 8; Check 13. |
| G6 Closed-absent image rows | Closed-schema image rows queue after the acknowledgement (gpt-image-2.5/2.6, Ideogram, Kling image, MAI, `minimax-h3-image` and others), including `gpt-image-2.6-flare` and `-sunburst` with `moderation`; the gpt-image, MAI, Ideogram (v4.5-edit, v4.6 and v4.6-edit) and Poyo.ai `minimax-h3-image` size rules land here. Qualifying custom sizes on `mai-image-2.7` also releases the typed custom sizes of `flux-3-klein*`, `gpt-image-2`, `gpt-image-2-edit` and `gpt-image-2.5/2.6`; each documented maximum fits within Gallery's 20 MP. | Checks 2, 5 and 13 (custom sizes on `mai-image-2.7`). |
| G6b More than 10 Poyo.ai references | **Delivered.** Poyo.ai `minimax-h3-image` edits with 11–16 ordered references, at most 10 of them local, Review promises their order; `nano-banana-pro-edit` edits with its documented 1–14, with the order caveat; with more than 10 local files Review shows the upload-limit message and offers no Queue. Ideogram's `reference_image_urls` on `ideogram-v4.5-edit` and `-v4.6-edit` is offered as a second-role reference input of 0–4 public URLs or local files, which count toward the 10 local files. | Check 4's `minimax-h3-image` clause and Check 13 with 11 and 16 references, and Check 13 for the second-role reference input on an Ideogram edit; built-app journey to verified Save. |
| G13 Gallery image limits | **Delivered.** 4K tiers and large explicit sizes, up to `minimax-h3-image`'s 20 MP, save within measured decode, download, transfer and per-tab read budgets. | Check 10; built-app save, offline reopen and original-bytes download at each raised bound. |
| G13b `kling-4.0-image` 8K | **Delivered.** Poyo.ai `kling-4.0-image` offers 8K on `text-to-image` and `reference-image-edit` with the 8K statement, and its 8192² PNG of up to 257 MiB saves on the 8K profile within decode, download, transfer and per-tab read budgets measured at that size, as G13's are at 20 MP ([D5](decisions.md#gallery-image-limits-g13b)). 8K at sizes other than `1:1` and at `auto` stays unknown with question 11. | Check 10, measured at 67,108,864 px; built-app save, offline reopen and original-bytes download at that bound. |
| G13c Image polling window | **ToAPIs at 300 s; Poyo.ai at 300 s (owner, 2026-12-01).** Image jobs track automatically for 300 s from their acknowledgement, twice Kling Image 4.0's "one 8K image about 2.5 minutes". `poll_deadline`'s CHECK accepts 120 s or 300 s ([D3](decisions.md#image-polling-window-g13c)), so Poyo.ai's change needed no migration. The window is now the first span of G13e's cycle. | Tracking fixtures at each provider's window; migration test. |
| G13d ToAPIs `kling-image-4.0` 8K | Once G10a admits the row, its 8K tier saves on G13b's 8K profile, keyed by its own provider, model and operation, if its page documents the output. | Check 10 on the ToAPIs row. |
| G13e Status-check cycles | **Delivered.** After its first span (the stored image or video window), an unfinished job is checked again for 5 minutes after each 5-minute pause until it ends, a read pauses, the provider's reported expiry passes or its documented retention ends (Poyo.ai 3 days, ToAPIs 30 days). Jobs shows the pause and its resume time, Refresh reads at once unless the provider holds the task, and a status 429 backs off every job on that provider ([decision](decisions.md#status-check-cycles-g13e)). | Cycle, SQL twin, restart, upgrade replay and 429 fixtures; built-app Jobs journey. |
| G7 Poyo.ai text-to-video | **Delivered.** 25 Poyo.ai text-to-video rows queue with data Save limits and their documented frame cells, including nine closed-absent rows after the acknowledgement; `wan3.0-text-to-video` becomes verified for booleans and optional `seed`, and `wan2.5-text-to-video` for free text; `h3-max` offers Poyo.ai's documented 5–15 s, 1080p and 50,000-character prompts. `runway-gen-4.5`, `wan2.6-text-to-video` and `seedance-1.0-pro` stay Review-only until a vendor frame bound is recorded, and `omni-flash`, `veo3.1-fast-official`, `veo3.1-lite-official` and `veo3.1-quality-official` while their model pages' example output is WebM (question 11). G7 also owns the `kling_elements` coverage items on the nine Kling video rows: 30 keys, because each of the eight text-to-video keys carries a quoted narrowing that limits elements to other modes. | Checks 4, 5, 6, 8, 10 and 13. |
| G7b Poyo.ai derived prices | 33 more derived rows quote Poyo.ai's published price: 25 text-to-video rows from whole billing tables and 8 text-to-image rows. Seven more text-to-video forms (the 3 frame-held rows and the 4 held for their WebM example) publish when their rows queue. H3 Max 1080p quotes after the next upstream revision. A derived video Review asks for unknown-price consent only when its price is unknown. | Check 7. |
| G7c Poyo.ai maximum and edit prices | 29 more queued operations quote since the 2026-11-30 re-bundle: gpt-image-2.5/2.6 Flare and Sunburst "at most N credits", without unknown-price consent; `gpt-image-2`, `ideogram-v4.6` and `minimax-h3-image` at their billed tier; 21 edits and background removal from operation-scoped rate keys and reference counts, `ideogram-v4.6-edit` at `auto` as a maximum. The 12 left (Flux usage, MAI tokens, `gpt-image-2.6-fixed` under question 7) stay unknown, each named. | Check 7. |
| G8 Poyo.ai frames | **Delivered.** First and first-and-last frames from public URLs qualify on H3 Max, then derived rows follow with reviewed role notes: input-following rows within each tier's shape bound, with the framing statement bound at Review, and explicit-ratio rows on their text cells. Scalar rows (`start_image_url`, `end_image_url`) get role notes and stay Review-only with reasons. | Check 13. |
| G8c Poyo.ai local frames | **Delivered.** Local JPEG and PNG start and end frames qualify on H3 Max and then queue on all 36 keys that take URL frames: they upload in role order, one upload per distinct file, before one POST, after Siluet checks the cleaned image's shape against the tier's stated shape. | Check 13 with local files on H3 Max; built-app journey to Save and offline reopen, including one file in both slots. |
| G16 Largest output by default | **Delivered.** Every derived Poyo.ai row and H3 Max text-to-video start on their largest verifiable resolution or size tier, at the preselected ratio where that tier offers it and otherwise the closest; a later choice that refuses the tier moves to the nearest allowed one, ties going up. | Literal tables of changed and unchanged rows, the contract digest diff, and a built-app journey on Kling 8K, Seedance 2 and H3 Max. |
| G15 Output ratio from the input | **Delivered.** The ratio of a Poyo.ai edit or frame operation starts at the documented follow value or the closest ratio the model offers to a local reference 1 or starting frame, at the selected tier; a creator's choice sticks, with a Match button, and a link says why it is not matched. | Literal tables of matched and changed rows; matcher, transition and re-rank tests; built-app journeys on an image edit, a frame row and ToAPIs Seedream 5.5. |
| G8b Poyo.ai image references | `reference_image_urls` qualifies on H3 Max, then derived reference-to-video rows follow. Each reference-to-video key calls G15's matcher with the first `reference_image_urls` item, so a link keeps the preselect. | Check 13. |
| G14 Gallery video limits | 1080p, 2K and 4K clips save and reopen offline in the built app within measured budgets, including the per-tab read limit; D1's 64 MiB cost line is amended with the measured bound; `videoResponse` declares `X-Siluet-Length`, as G13's streamed image GET does, so the tab reserves a clip's verified length; new structures only after an approved real sample. | Check 10; built-app save, offline reopen and original-bytes download at each raised bound. |
| G9 Inventory snapshot | Settings and Review show listed, absent or unknown per exact ToAPIs model, with Check again. | Check 11; migration test. |
| G10a ToAPIs text-to-image | Admitted ToAPIs image rows queue with disclosure and unknown-price consent, without correlation; pages that neither name nor link the status route stay Review-only. The Seedream 5.5 edit calls G15's matcher for `aspect_ratio` at the selected `resolution`; its page documents no follow value, so an omitted ratio loses to the closest ratio when the shape is known. | Checks 4–6 and 13. |
| G10b ToAPIs image edits | Admitted rows edit with references; `minimax-h3-image` qualifies up to 16 with `n: 1`, if it passes the other admission checks. | Checks 8 and 13. |
| G11a ToAPIs text-to-video | The adapter serves every admitted exact ID; text-to-video rows queue. | Checks 5, 10 and 13. |
| G11b ToAPIs frames | First and first-and-last frame rows queue. | Check 13. |
| G11c ToAPIs reference generation | Image-reference, frame-and-image-reference and one-reference-video rows queue, each qualified on its first admitted row, apart from edit. | Check 13. |
| G11d ToAPIs source edit | Admitted non-Seedance video-edit rows queue with an upstream or documented bound. | Checks 10 and 13. |
| G12 Engine reconciliation | Every engine-scope pair and option has its final state against the frozen D2 baseline (a later re-pin before the tag reopens this recount), and the engine's share of the tag-blocking count is zero or each remainder has an owner-approved scope change. | Check 14; recount recorded in the ledger. |

**Bespoke work outside the engine, for Phase 3.** Each needs a new class or contract on its family representative, then joins as data. The [inventory](catalog-engine-inventory.md) counts each:

- layer decomposition: Poyo.ai `seedream-5.5-layerize`, ToAPIs `layer_decomposition`
- audio and avatars: `reference_audio_urls`, `audio_url`, driving-audio and public-avatar operations (HeyGen, Kling Avatar, OmniHuman, `sync-lipsync-3`)
- video and mixed references: multimodal, image-and-video, subject-and-motion and subject-and-media references
- subjects and non-URL characters (`subjects-to-video`, `sora-2-vvip` personas)
- positioned, last-frame-only and multi keyframes; draft and draft-to-final chains; multi-shot
- source-video work on Poyo.ai: edit, video-to-video, motion, character replacement, upscaling, background removal, translation (Review-only at 360 s)
- video extension, the ToAPIs `/v1/videos` envelope and remix routes, and Midjourney actions
- masks, markup and localized edits; multi-output and image sets; GIF and SVG output
- music-task prerequisites (`generate-music-cover`, `create-music-video`)
- local MP4, WAV and other formats (Uploads 1 and 2)

Long, webpage and e-commerce images and image translation stay in the engine. They join G4, G5 or G10 once G13 covers a documented output bound, and translation once a reviewed rule types its language strings (question 6). The translator's three catalog-only options follow question 7.

## Open questions

For the owner or council. The former question 1 is settled: G14 amends D1's 64 MiB cost line with the measured bound. The former question 12 is settled: on 2026-12-01 the owner chose to keep checking Poyo.ai jobs in cycles although status-query billing is undocumented (G13e).

2. **ToAPIs image pages that neither name nor link the status route.** These rows are Review-only, and their number is unknown until G10a reads every page. *Recommendation:* keep the rule, and ask ToAPIs to link the generic route.
3. **Number options.** Only `kling-1.6/pro` and `/standard` (`cfg_scale`) and the Phase 3 upscaler use `number`. Neither the Kling 1.6 page nor its OpenAPI spec documents an output frame size, so neither row has a Save bound, and the class has no admitted representative. *Recommendation:* name `kling-1.6/pro` the number representative once Poyo.ai documents a frame size, and keep both rows unknown until then. Approve a scope change for them only if none is documented before G12.
4. **More than 10 references.** Settled in round 4: G6b qualifies the class on Poyo.ai `minimax-h3-image`, and G10b on ToAPIs `minimax-h3-image`.
5. **Explicit D4 refusals.** Settled in round 4: none is known, and ToAPIs `minimax-h3-image` is open-absent. Any explicit refusal found later needs a D4 decision before it counts.
6. **Free text and language strings on Poyo.ai images.** Only `qwen-image-3` and `qwen-image-3-pro` carry free text (`negative_prompt`) on Poyo.ai images, and none of their sources states an output count. Both rows are pending, and the class has no representative. `poyo-ai/image-translator`'s `source_language` and `target_language` are untyped strings with no documented domain, so they have no covered path without a reviewed rule. *Recommendation:* keep these rows unknown with this question, ask Poyo.ai to document the output count and the language codes, type the languages by a reviewed rule once documented, and decide at G12.
7. **Fields one source lists while the other is closed.** `gpt-image-2.6-fixed` (`resolution`), `poyo-ai/image-translator` (`protect_text`, `synthesis_on_image`, `translate_on_image`) and the Phase 3 `poyo-ai/video-translator` (`wy_need_text`, `voice_role_id`, `remove_bg_audio`) list fields in the catalog that their closed OpenAPI inputs do not. `kling-4.0` listed `dynamic_range` in its OpenAPI input while its `747e5d7` entry was closed without it; the `ec73207` entry lists it, so it left this question at the re-pin. *Recommendation:* never offer them, keep each option unknown, report the difference to Poyo.ai, and approve a scope change at G12 for any that remain.
8. **Disputed domains.** The catalog and the OpenAPI input list some fields with different limits, such as `seedream-4.5` `n` (1–15 against 1–6) and `gpt-image-2.6-flare` `output_format` (`gif` only in the catalog). Sources can also dispute a combination: on `gpt-image-2.5-flare`, `-2.5-sunburst`, `-2.6-flare` and `-2.6-sunburst`, the docs and schemas allow `size: auto` with `resolution` `2K` or `4K` ("billed at the `1K` tier"), and the catalog billing note ("auto size only supports 1K") and Poyo.ai's generation page refuse it. Siluet refuses the pair. On the same four rows the catalog bills a custom size at the selected `resolution` ("Uses resolution, except custom WIDTHxHEIGHT at 2K with more than 4194304 pixels is billed at 4K"), and the docs and schemas by its pixels "or the selected `resolution` if it is higher": they differ at a custom size at `1K` above 1,572,864 px, whose price is unknown. That size stays covered and offered, so coverage and the inventory do not list it. The [inventory](catalog-engine-inventory.md#disputed-domains) lists the others. *Recommendation:* offer the shared domain, keep the disputed values unknown, report them to Poyo.ai, and approve a scope change at G12 for any that remain.
9. **Edit output count for gpt-image-2.5 and 2.6 Fixed, Flare and Sunburst, and for the `qwen-image-2.1` and `seedream-5.0-flash-edit` edits.** Their inputs state one output only for generation, so their edit rows stay pending. `qwen-image-2.1` "generates one image from text, combines up to 10 reference images, or applies a mask edit", and `seedream-5.0-flash` "generates one image from text or edits 1 to 10 reference images": the one image belongs to generation. Their text-to-image rows are unaffected. *Recommendation:* keep them unknown with this question, ask Poyo.ai to state the edit output count, and decide at G12.
10. **Prompt limit not documented.** Some rows' schemas and pages state no limit for `prompt` or a free-text option. The [inventory](catalog-engine-inventory.md#prompt-limits) lists them. Queue enforces Siluet's envelope, 4,000 UTF-8 bytes on video and 5,000 code points on images, and coverage reports that free text as unknown. *Recommendation:* ask each provider to state the limit, raise the composer to it once stated, and approve a scope change at G12 for any that remain.
11. **Undocumented domains and maximums.** Some options have no documented domain or maximum: prose-only strings marked "omitted until documented" in the [inventory](catalog-engine-inventory.md#prose-only-domains), Seedream 4.5 and 5.0 Lite custom sizes, and any option whose maximum output Gallery cannot bound. Each is omitted or keeps today's Gallery limit, and its state is unknown. *Recommendation:* ask the provider to document each, type it by a reviewed rule once documented, and approve a scope change at G12 for any that remain.

## Unverified

- Which ToAPIs pages name or link the image status route.
- Whether undocumented filtering fields have any effect on either provider, including the 89 open-absent IDs whose OpenAPI inputs are open without the field.
- The REST state of the eight IDs added at `ec73207` that have no OpenAPI spec.
- Which branch of a multi-model OpenAPI spec applies to each model. The throwaway projection takes their union, so it may miss a catalog-only field or report a disputed domain that one branch does not have. G2a resolves each branch.
- Whether order matters for ToAPIs `minimax-h3-image` references.
- Whether the model pages state prompt limits for the rows whose schemas are silent. The round-6 survey read only schemas and their descriptions.
- Custom-size ranges for Seedream 4.5 and 5.0 Lite.
- Actual output dimensions per tier and ratio, delivered types when a format is requested, and the largest outputs and decode costs G13 and G14 must measure.
- Per-key Poyo.ai entitlement.
- Whether Poyo.ai enforces an undocumented reference maximum. Rows without one offer 1–10 references, and more is unknown with question 11.
- Whether order or role matters among Ideogram's `reference_image_urls`. No source states an order, and only the v4.6-edit page states a role ("Reference images guide the style or content"). Review states the caveat and promises neither. It has no numbered question, because no answer would change what Siluet sends.
- Whether ToAPIs' Markdown pages are stable enough to hash without false drift.

## Sources

- PoYo capability catalog at [`747e5d7`](https://github.com/PoyoAPI/poyo-devtools/blob/747e5d75319585d66396a3c05bd1b97d9390ce74/artifacts/capability-catalog.json) (committed 2026-11-19) and [`ec73207`](https://github.com/PoyoAPI/poyo-devtools/blob/ec7320720913a55f955e1bf6a651e9c38bd356c5/artifacts/capability-catalog.json) (2026-11-26, the upstream head when G2c re-pinned on 2026-11-27), compared with `c89a6a4`. Fetched 2026-11-26.
- [PoYo docs index](https://docs.poyo.ai/llms.txt) and REST pages for Nano Banana 2, 2 New, 2 Lite, Kling 1.6, Kling 3.0, Kling 4.0, Seedance 2.5, Flux 3 Max, Ideogram v4.6, Gemini Omni 1.1 and 1.2 Flash, and the image translator, video background removal, video translator and video upscaler tools, accessed 2026-11-26. Qwen Image 3 and Nano Banana 2 Lite pages re-read 2026-11-26.
- The 175 PoYo OpenAPI specs that the docs index lists under "OpenAPI Specs", fetched 2026-11-26. The [inventory](catalog-engine-inventory.md#poyoai-openapi-specs) holds their digests.
- ToAPIs [model list](https://docs.toapis.com/docs/en/api-reference/chat/list-models), [image status](https://docs.toapis.com/docs/en/api-reference/tasks/image-status), [GPT Image 2](https://docs.toapis.com/docs/en/api-reference/images/gpt-image-2/generation), [Seedream 5.5](https://docs.toapis.com/docs/en/api-reference/images/seedream-5.5/generation), [MiniMax H3 Image](https://docs.toapis.com/docs/en/api-reference/images/minimax-h3-image/generation) (Markdown SHA-256 `bbb2b08…`) and [Seedance 2.5](https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation), accessed 2026-11-26. The [public catalog](https://docs.toapis.com/docs/en/api-reference/models) snapshot is dated 2026-11-10.
