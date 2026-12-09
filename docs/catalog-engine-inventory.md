# Catalog engine · remaining-work inventory

Generated on 2026-11-27 from the [ledger](media-catalog.v1.json) (observed 2026-11-22, with the Poyo.ai catalog re-pinned to `ec73207` on 2026-11-27) by expanding each documented row into its `(provider, ID, route, operation)` keys. It is a snapshot for [the catalog engine spec](SPEC-catalog-engine.md): from G2a, `bun run catalog:coverage` regenerates this inventory, with option gaps per derived row, and CI fails on any difference. **G*n*** is an engine slice, **P3** is bespoke Phase 3 work, and **Q** is an evidence question. Every item lands before the v0.1.0 tag ([D11](decisions.md#d11--v010-waits-for-full-d2-coverage)).

<!-- catalog:coverage summary -->
Expanded keys: 669, of which Poyo.ai 333 (16 verified) and ToAPIs 336 (14 verified). Engine slices hold 433, Phase 3 154 and evidence questions 82. Aliases add no keys. Midjourney `imagine` counts on its primary route. The two reviewed ToAPIs Kling image-reference aliases count under first-frame generation. `catalog:coverage` names each pending key's reason.

Keys: verified 30, contract-covered 199, pending 332, unsupported 10, unknown 98. Option obligations of the derived Poyo.ai rows and the typed ToAPIs rows: 2470 (Poyo.ai 1870, ToAPIs 600); verified 121, contract-covered 838, pending 964, unsupported 0, unknown 547. Fixed values (the D4 `false`, a pinned `n: 1`, a fixed sentinel) add none.

The 4 verified ToAPIs operations each add one placeholder item until their page descriptors type their options. Each is pending, and its operation counts as an incomplete composer (C).

**Tag-blocking count: 529.** It counts operations, not options: Blocking operations (A) 386; untested classes (B) 14; local-file kinds (B-local) 6; operations that can queue with an incomplete composer (C) 59; operations that can queue with output Gallery cannot save yet (D) 64; items a guard catches (E) 0.

Untested classes: Poyo.ai image: oneOf, elements, anyOf, nested object; Poyo.ai video: reference video, reference audio, frames beside references, elements; ToAPIs image: more than one output, nested object, number, free text; ToAPIs video: nested object, free text. Local-file kinds: Poyo.ai image: local GIF; ToAPIs image: local WebP, local GIF; ToAPIs video: local audio (WAV), local source video (MP4), local reference video (MP4).

Listed gaps, which never block: image operations whose docs don't state their output count 36; facts an approved check could not settle, including reviewed pages with no status route 8; single values left out because no bound is documented 5.
<!-- /catalog:coverage -->

Reference counts and Kling elements are counted per key. Each Poyo.ai `reference-image-edit` key has one reference item: a Queue-eligible key only its tail above 10 when its maximum is undocumented (question 11), and none when documented, because G6b offers a documented maximum whole and qualifies more than 10 references on `minimax-h3-image`; any other key its whole range. Ideogram's `reference_image_urls` on the two edit keys is a second-role reference that G6b qualifies on `ideogram-v4.6-edit`. The six Kling image keys have a Phase 3 "character and object elements" item. The `kling_elements` input on the nine Kling video rows has a Phase 3 item on 30 keys, owned by G7. The eight text-to-video keys carry none, because each source limits elements to other modes and G7 narrows them with that quote.

## Documented operations

<!-- catalog:coverage operations -->
| Assigned to | Provider | Operation | Keys | Verified |
| --- | --- | --- | ---: | ---: |
| G4 | Poyo.ai | `text-to-image` | 32 | 3 |
| G4 within G13's 20 MP, else a later slice · Q: documented output bound | Poyo.ai | `text-to-long-image` | 1 |  |
| G5 | Poyo.ai | `reference-image-edit` | 34 | 2 |
| G5 · Q: target-language option | Poyo.ai | `image-translation` | 1 |  |
| G5 within G13's 20 MP, else a later slice · Q: documented output bound | Poyo.ai | `reference-guided-long-image-generation` | 1 |  |
| G6 | Poyo.ai | `text-to-image` | 18 | 1 |
| G6 | Poyo.ai | `reference-image-edit` | 15 | 2 |
| G6 | Poyo.ai | `image-background-removal` | 1 | 1 |
| G7 | Poyo.ai | `text-to-video` | 40 | 3 |
| G8 | Poyo.ai | `first-frame-to-video` | 21 | 1 |
| G8 | Poyo.ai | `first-and-last-frame-to-video` | 20 | 1 |
| G8b | Poyo.ai | `reference-to-video` | 13 | 1 |
| G10a | ToAPIs | `text-to-image` | 39 | 2 |
| G10b | ToAPIs | `reference-image-edit` | 39 | 2 |
| G10b within G13's 20 MP, else a later slice · Q: documented output bound | ToAPIs | `reference-guided-ecommerce-image` | 1 |  |
| G10b within G13's 20 MP, else a later slice · Q: documented output bound | ToAPIs | `reference-guided-webpage-image` | 1 |  |
| G11a | ToAPIs | `text-to-video` | 43 | 4 |
| G11b | ToAPIs | `first-frame-to-video` | 43 | 1 |
| G11b | ToAPIs | `first-and-last-frame-to-video` | 26 | 1 |
| G11b | ToAPIs | `image-to-video` | 1 |  |
| G11c | ToAPIs | `image-reference-to-video` | 22 | 1 |
| G11c | ToAPIs | `video-reference-to-video` | 9 | 1 |
| G11c | ToAPIs | `frame-and-image-reference-to-video` | 2 |  |
| G11c | ToAPIs | `multimodal-reference-to-video` | 1 | 1 |
| G11d | ToAPIs | `video-edit` | 9 | 1 |
| Q · documented MP4 output | Poyo.ai | `first-frame-to-video` | 4 |  |
| Q · documented MP4 output | Poyo.ai | `reference-to-video` | 4 |  |
| Q · documented MP4 output | Poyo.ai | `text-to-video` | 4 |  |
| Q · documented MP4 output | Poyo.ai | `first-and-last-frame-to-video` | 3 |  |
| Q · documented Save bound | Poyo.ai | `text-to-video` | 1 |  |
| Q · documented frame size | Poyo.ai | `first-frame-to-video` | 29 |  |
| Q · documented frame size | Poyo.ai | `first-and-last-frame-to-video` | 13 |  |
| Q · documented frame size | Poyo.ai | `text-to-video` | 7 |  |
| Q · documented frame size | Poyo.ai | `reference-to-video` | 6 |  |
| Q · documented frame size | Poyo.ai | `image-reference-to-video` | 2 |  |
| Q · documented one output | ToAPIs | `reference-image-edit` | 2 |  |
| Q · documented one output | ToAPIs | `text-to-image` | 2 |  |
| Q · documented output bound | ToAPIs | `text-to-webpage-image` | 1 |  |
| Q · file and webpage references (accepted types, who fetches) | ToAPIs | `file-reference-to-video` | 2 |  |
| Q · file and webpage references (accepted types, who fetches) | ToAPIs | `webpage-reference-to-video` | 2 |  |
| P3 · GIF and SVG output | Poyo.ai | `text-to-svg` | 3 |  |
| P3 · GIF and SVG output | Poyo.ai | `text-to-gif` | 2 |  |
| P3 · GIF and SVG output | Poyo.ai | `image-to-svg` | 1 |  |
| P3 · GIF and SVG output | Poyo.ai | `reference-guided-text-to-svg` | 1 |  |
| P3 · GIF and SVG output | ToAPIs | `image-to-gif` | 4 |  |
| P3 · GIF and SVG output | ToAPIs | `text-to-gif` | 4 |  |
| P3 · GIF and SVG output | ToAPIs | `text-to-svg` | 4 |  |
| P3 · Midjourney actions | ToAPIs | `blend` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `edits` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `high-variation` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `image-to-video` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `imagine` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `low-variation` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `mask-inpainting` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `pan` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `parent-task-image-to-video` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `remix-strong` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `remix-subtle` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `reroll` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `upscale` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `variation` | 1 |  |
| P3 · Midjourney actions | ToAPIs | `zoom` | 1 |  |
| P3 · ToAPIs /v1/videos envelope, remix and extend | ToAPIs | `first-frame-to-video` | 3 |  |
| P3 · ToAPIs /v1/videos envelope, remix and extend | ToAPIs | `image-reference-to-video` | 3 |  |
| P3 · ToAPIs /v1/videos envelope, remix and extend | ToAPIs | `text-to-video` | 3 |  |
| P3 · ToAPIs /v1/videos envelope, remix and extend | ToAPIs | `video-extension` | 3 |  |
| P3 · ToAPIs /v1/videos envelope, remix and extend | ToAPIs | `video-remix` | 3 |  |
| P3 · ToAPIs /v1/videos envelope, remix and extend | ToAPIs | `first-and-last-frame-to-video` | 2 |  |
| P3 · ToAPIs /v1/videos envelope, remix and extend | ToAPIs | `video-reference-to-video` | 1 |  |
| P3 · audio and avatar inputs | Poyo.ai | `image-and-driving-audio-to-avatar-video` | 6 |  |
| P3 · audio and avatar inputs | Poyo.ai | `character-video-and-driving-audio-to-avatar-video` | 3 |  |
| P3 · audio and avatar inputs | Poyo.ai | `driving-audio-to-video` | 2 |  |
| P3 · audio and avatar inputs | Poyo.ai | `public-avatar-and-driving-audio-to-video` | 2 |  |
| P3 · audio and avatar inputs | Poyo.ai | `public-avatar-and-text-to-video` | 2 |  |
| P3 · draft and draft-to-final chain | ToAPIs | `draft-to-final-video` | 1 |  |
| P3 · draft and draft-to-final chain | ToAPIs | `draft-video-generation` | 1 |  |
| P3 · layer decomposition | Poyo.ai | `image-layer-decomposition` | 1 |  |
| P3 · layer decomposition | ToAPIs | `image-layer-decomposition` | 2 |  |
| P3 · mask, markup and localized edits | Poyo.ai | `mask-image-edit` | 9 |  |
| P3 · mask, markup and localized edits | Poyo.ai | `localized-mask-image-edit` | 1 |  |
| P3 · mask, markup and localized edits | ToAPIs | `mask-image-edit` | 4 |  |
| P3 · mask, markup and localized edits | ToAPIs | `markup-guided-image-edit` | 2 |  |
| P3 · multi-output and image sets | Poyo.ai | `sequential-image-set` | 1 | 1 |
| P3 · multi-output and image sets | ToAPIs | `sequential-image-set` | 4 |  |
| P3 · multi-shot | Poyo.ai | `multi-shot-video-generation` | 9 |  |
| P3 · multi-shot | ToAPIs | `multi-shot-video-generation` | 1 |  |
| P3 · music and parent-task prerequisites | Poyo.ai | `music-task-to-cover-image` | 1 |  |
| P3 · music and parent-task prerequisites | Poyo.ai | `music-track-to-video` | 1 |  |
| P3 · positioned, last-frame and multi keyframes | Poyo.ai | `positioned-keyframes-to-video` | 2 |  |
| P3 · positioned, last-frame and multi keyframes | Poyo.ai | `last-frame-to-video` | 1 |  |
| P3 · positioned, last-frame and multi keyframes | ToAPIs | `keyframes-to-video` | 1 |  |
| P3 · source-video operations on Poyo.ai | Poyo.ai | `video-edit` | 6 |  |
| P3 · source-video operations on Poyo.ai | Poyo.ai | `image-and-motion-video-to-video` | 3 |  |
| P3 · source-video operations on Poyo.ai | Poyo.ai | `video-background-removal` | 1 |  |
| P3 · source-video operations on Poyo.ai | Poyo.ai | `video-character-replacement` | 1 |  |
| P3 · source-video operations on Poyo.ai | Poyo.ai | `video-dubbing-and-subtitle-translation` | 1 |  |
| P3 · source-video operations on Poyo.ai | Poyo.ai | `video-to-video` | 1 |  |
| P3 · source-video operations on Poyo.ai | Poyo.ai | `video-upscaling` | 1 |  |
| P3 · subjects and non-URL characters | ToAPIs | `character-reference-to-video` | 1 |  |
| P3 · subjects and non-URL characters | ToAPIs | `subjects-to-video` | 1 |  |
| P3 · video extension | Poyo.ai | `video-extension` | 1 |  |
| P3 · video extension | ToAPIs | `video-extension` | 6 |  |
| P3 · video or audio references | ToAPIs | `multimodal-reference-to-video` | 13 |  |
| P3 · video or audio references | ToAPIs | `subject-and-media-reference-to-video` | 3 |  |
| P3 · video or audio references | ToAPIs | `image-and-video-reference-to-video` | 2 |  |
| P3 · video or audio references | ToAPIs | `subject-and-motion-reference-to-video` | 2 |  |
| P3 · video or audio references | ToAPIs | `image-and-audio-reference-to-video` | 1 |  |
| P3 · video or audio references | ToAPIs | `image-and-motion-video-to-video` | 1 |  |
<!-- /catalog:coverage -->

## ToAPIs frame slots

The Starting and Ending frame dispositions follow each documented G11b operation. A family’s qualified local-file transport does not qualify its other frame slots.

<!-- catalog:coverage toapis-frame-admissions -->
| Model | Route | Operation | Slot | Public link | Local file |
| --- | --- | --- | --- | --- | --- |
| `doubao-seedance-1-0-pro-fast` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `doubao-seedance-1-0-pro-quality` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `doubao-seedance-1-0-pro-quality` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `doubao-seedance-1-0-pro-quality` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `doubao-seedance-1-5-pro` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `doubao-seedance-1-5-pro` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `doubao-seedance-1-5-pro` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `gemini-omni-1.1-flash-preview` | `POST /v1/videos` | `first-frame-to-video` | Starting frame | pending | Held |
| `gemini-omni-1.1-flash-preview` | `POST /v1/videos` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `gemini-omni-1.1-flash-preview` | `POST /v1/videos` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `gemini-omni-1.1-flash-preview-official` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `gemini-omni-1.1-flash-preview-vip` | `POST /v1/videos` | `first-frame-to-video` | Starting frame | pending | Held |
| `gemini-omni-1.2-flash-preview` | `POST /v1/videos` | `first-frame-to-video` | Starting frame | pending | Held |
| `gemini-omni-1.2-flash-preview` | `POST /v1/videos` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `gemini-omni-1.2-flash-preview` | `POST /v1/videos` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `gemini-omni-flash-preview-official` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `grok-imagine-video-1.5-official` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `grok-imagine-video-official` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `grok-video-1.0` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `grok-video-1.5` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `happyhorse-1.1` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `kling-3.0-turbo` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `kling-4.0-flash` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `kling-v2-6` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `kling-v2-6` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `kling-v2-6` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `kling-v3` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `kling-v3` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `kling-v3` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `kling-v3-omni` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `kling-v3-omni` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `kling-v3-omni` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `kling-video-o1` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `kling-video-o1` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `kling-video-o1` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `MiniMax-H3` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-H3` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-H3` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `MiniMax-H3-Highspeed` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-H3-Highspeed` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-H3-Highspeed` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `MiniMax-H3-Lite` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-H3-Lite` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-H3-Lite` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `MiniMax-H3-Max` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-H3-Max` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-H3-Max` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `MiniMax-H3-Max-Turbo` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-H3-Max-Turbo` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-H3-Max-Turbo` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `MiniMax-Hailuo-02` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-Hailuo-02` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-Hailuo-02` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `MiniMax-Hailuo-2.3` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `MiniMax-Hailuo-2.3-Fast` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `seedance-2` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `seedance-2` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `seedance-2` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `seedance-2-fast` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `seedance-2-fast` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `seedance-2-fast` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `seedance-2-mini` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | Queue | Queue (JPEG or PNG) |
| `seedance-2-mini` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | Queue | Held (follow-on) |
| `seedance-2-mini` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | Queue | Held (follow-on) |
| `seedance-2-5` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | Queue | Held |
| `seedance-2-5` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | Queue | Held |
| `seedance-2-5` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | Queue | Held |
| `seedance-2-5-flash` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `seedance-2-5-flash` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `seedance-2-5-flash` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `sora-2-vvip` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | unsupported | Held |
| `veo3.1-fast` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `veo3.1-fast` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `veo3.1-fast` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `veo3.1-lite` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `veo3.1-lite` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `veo3.1-lite` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `Veo3.1-fast-official` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `Veo3.1-fast-official` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `Veo3.1-fast-official` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `Veo3.1-lite-official` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `Veo3.1-lite-official` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `Veo3.1-lite-official` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `Veo3.1-quality-official` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `Veo3.1-quality-official` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `Veo3.1-quality-official` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `viduq3-pro` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `viduq3-pro` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `viduq3-pro` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `viduq3-turbo` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `viduq3-turbo` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `viduq3-turbo` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `viduq3-pro-fast` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `viduq4-preview` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `wan2.6` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `wan2.6-flash` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `wan3.0-video` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `wan3.0-video` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `wan3.0-video` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
| `wan3.0-video-prime` | `POST /v1/videos/generations` | `first-frame-to-video` | Starting frame | pending | Held |
| `wan3.0-video-prime` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Starting frame | pending | Held |
| `wan3.0-video-prime` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | Ending frame | pending | Held |
<!-- /catalog:coverage -->

## Poyo.ai link-only video references

These Poyo.ai `reference-to-video` keys take public links. H3 Max is the local JPEG and PNG representative.

<!-- catalog:coverage link-only-video-references -->
- `gemini-omni-1.1-flash`
- `gemini-omni-1.2-flash`
- `grok-imagine-video-1.5`
- `happy-horse`
- `happy-horse-1.1`
- `kling-4.0-flash`
- `seedance-2-fast`
- `seedance-2.5-flash`
- `wan2.7-reference-to-video`
- `wan3.0-prime-reference-to-video`
- `wan3.0-reference-to-video`
<!-- /catalog:coverage -->

## Discovery-only IDs

Listed without an exact route or operation, so they add nothing to the documented count. Each needs its exact public request and result contract (Q) before the ledger can place it.

| Provider | IDs | Advertised operations |
| --- | --- | --- |
| Poyo.ai | `gpt-image-1-edit-official` | reference-image-edit |
| Poyo.ai | `gpt-image-1-official` | text-to-image |
| Poyo.ai | `gpt-image-1.5-edit-official` | reference-image-edit, mask-image-edit |
| Poyo.ai | `gpt-image-1.5-official` | text-to-image |
| Poyo.ai | `veo3.1-extend` | video-extension |
| ToAPIs | `doubao-seedream-5-0-lite` | text-to-image, reference-image-edit |
| ToAPIs | `doubao-seedream-5-0-pro-global` | text-to-image, reference-image-edit |
| ToAPIs | `gemini-2.5-flash-image-preview-vip` | none stated |
| ToAPIs | `gemini-3.1-flash-lite-image-official` | text-to-image, reference-image-edit |
| ToAPIs | `gemini-3.1-pro` | none stated |
| ToAPIs | `gemini-3.5-thinking` | none stated |
| ToAPIs | `gpt-image-2.5-flare-vip` | none stated |
| ToAPIs | `gpt-image-2.5-sunburst-vip` | none stated |
| ToAPIs | `grok-imagine-1.0` | none stated |
| ToAPIs | `grok-imagine-1.0-edit` | none stated |
| ToAPIs | `grok-imagine-video-1.5-official` | none stated |
| ToAPIs | `grok-imagine-video-official` | none stated |
| ToAPIs | `nano_banana`, `nano_banana_2`, `nano_banana_pro` | none stated |
| ToAPIs | `seedance-2-5-global` | text-to-video, image-to-video, video-reference-to-video, video-edit |
| ToAPIs | `seedance-2-fast-global` | text-to-video, image-to-video, video-reference-to-video, video-edit |
| ToAPIs | `seedance-2-global` | text-to-video, image-to-video, video-reference-to-video, video-edit |
| ToAPIs | `seedance-2-mini-global` | text-to-video, image-to-video, video-reference-to-video, video-edit |
| ToAPIs | `sora-2-official`, `veo3.1-quality` | none stated |

## Re-pin to `ec73207`

G2c moved both projections, the ledger and the v2 price feed from `747e5d7` (2026-11-19) to [`ec73207`](https://github.com/PoyoAPI/poyo-devtools/blob/ec7320720913a55f955e1bf6a651e9c38bd356c5/artifacts/capability-catalog.json) (2026-11-26, sha256 `844ed1d…`), the upstream head on 2026-11-27. The catalog grew from 252 to 266 entries and its in-scope entries from 162 to 173. The docs index and all 175 OpenAPI specs it lists were fetched again on 2026-11-27 and match the 2026-11-26 digests, so the OpenAPI projection keeps its date and only adds `bria-rmbg-3.0`'s input.

- Added in scope (11), placed in the ledger:
  - `ideogram-v4.6`, `ideogram-v4.6-edit`: already documented from their pages, now pinned (closed-absent, closed by both schemas)
  - `bria-rmbg-3.0`: `image-background-removal`, G5 ("Remove the background from one image and return a transparent PNG", one public URL and an optional prompt)
  - `recraft-v4.1`, `-flash`, `-pro`: `text-to-image`, G4 ("One image per request")
  - `recraft-v4.1-vector`, `-pro-vector`: `text-to-svg`, P3 GIF and SVG output ("One SVG per request")
  - `ltx-2.5-fast`, `ltx-2.5-pro`: `text-to-video` (G7), `first-frame-to-video` and `first-and-last-frame-to-video` (G8), and `driving-audio-to-video` (P3 audio and avatar inputs)
  - `sync-lipsync-3`: `character-video-and-driving-audio-to-avatar-video` and `image-and-driving-audio-to-avatar-video`, P3 audio and avatar inputs
- Added out of scope (3): `elevenlabs-scribe-v2` and `seed-tts-3.0` (audio), `gemini-4-neon` (chat)
- Removed (0): none
- Schema and billing changed (2):
  - `kling-4.0`: adds `dynamic_range` (`sdr`, `hdr`, with `hdr` only at 1080p or 4k through a `const` branch), `4k` resolution, 4k rates and an HDR surcharge
  - `seedance-2.5`: adds `4k` resolution and its rates

The eight added IDs without a docs page or OpenAPI spec (the LTX, Recraft and Sync IDs) take the catalog's D4 state alone, closed-absent, with the unreviewed-page sentence. No reviewed rule, override, count note or prose route was bound to a changed schema, so each keeps its hash: the four `flux-3-klein` size rules, the `seedream-5.5` and `h3-max` overrides and the two count notes. The question-10 page reviews are bound to REST page digests that this re-pin did not re-fetch. G2d's `catalog:drift` re-fetched all 17 pages on 2026-11-27, with the docs index, the 175 specs and the catalog at the upstream head (`ec73207`), and each matches its recorded digest. It also watches the ToAPIs model list (`sources.keyList`) and public catalog (`sources.snapshot`) at the Markdown digests in `scripts/media-catalog/sources/toapis-pages.json`. That baseline dates from their fetch on 2026-11-27, so changes between the catalog's 2026-11-10 snapshot and that date are not verified by it; G9 and G10a re-read both pages.

G9 re-read the ToAPIs model list and public catalog anonymously on 2026-11-28. Both match their recorded digests, so the baseline moves to that access date unchanged. The inventory snapshot reads only `type=image` or `type=video` for an operation's output media.

## ToAPIs image pages, re-read on 2026-12-04 (G10a and G10b)

G10a read the docs index, the model list, the public catalog and the 31 ToAPIs pages behind the 42 `text-to-image` and `text-to-webpage-image` keys anonymously on 2026-12-04. Each page is a descriptor under `src/lib/shared/media-catalog/toapis/`, bound to the SHA-256 of its Markdown, and `catalog:drift` watches each digest, the docs index and the lines where each page names or links the image status route. The model list, the catalog (now checked on 2026-12-01) and the Seedream 5.5 page changed and are re-bound. The catalog no longer lists the two Gemini VIP IDs or `gpt-4o-image`.

- **32 text-to-image IDs on 22 pages can queue.** Each page names or links the image status route and documents one output. Each row retains its own page hash, fields and Save bound. H3 qualifies the shared request path through offline submission, polling and Gallery fixtures.
- **Question 2: 4 IDs** neither name nor link the status route: `gpt-4o-image`, `gpt-image-2`, `gpt-image-2-official` and `gpt-image-2-vip`.
- **Three open evidence questions.** Flux Kontext Max and Pro state no output count, and Kling Image 4.0 Long states one output but no output size.
- **Provider-unsupported: 5 keys.** ToAPIs retired `gemini-3-pro-image-preview-vip` and `gemini-3.1-flash-image-preview-vip`; their ledger rows stay documented, and each key carries the retirement notice as evidence. The Seedream 5.0 Pro page says sequential multi-image generation is not supported, so its `sequential-image-set` key carries that line ([below](#provider-unsupported-pairs)).

**Reference edits.** G10b types the 32 admitted ordinary edits from the same pages and binds each model's count and local file limits. H3 qualifies 16 references with one output. Kling Image 4.0 documents array order and lowers the prompt cap at eight references. Its 8K tier remains held on both operations because ToAPIs does not document 8K dimensions. The four status-route questions and the two Flux Kontext output-count questions also apply to their edits. Seedream 5.5's shipped edit now has typed coverage. The release counter classifies the remaining operations and classes in the summary above.

**ToAPIs image prices.** Review uses the bundled public global-site rate for the exact model and tier. An unmatched tier, an unpriced reference count or enabled Gemini grounding requires unknown-cost consent. Kling and Qwen rates can vary by account region.

**Ledger follow-ups.** The 5.0 and 5.0 Pro pages accept `doubao-seedream-5-0-lite` and `doubao-seedream-5-0-pro-global` as `model` values, whose ledger rows are still discovery-only.

## Values left out without a documented bound

[Listed gap 3](SPEC-catalog-engine.md#the-tag-blocking-count): each operation still queues, and these values wait for a documented bound. They do not block the tag, and the release notes list them. A count with no documented maximum sends `n: 1` ([multi-output image sets](SPEC-multi-output-image-sets.md#slices), S8).

<!-- catalog:coverage value-gaps -->
| Provider | ID | Operation | Left out |
| --- | --- | --- | --- |
| Poyo.ai | `flux-dev` | `text-to-image` | `n` 2–…: no documented maximum |
| Poyo.ai | `flux-dev` | `reference-image-edit` | `n` 2–…: no documented maximum |
| Poyo.ai | `flux-schnell` | `text-to-image` | `n` 2–…: no documented maximum |
| Poyo.ai | `grok-imagine-image-quality` | `text-to-image` | `n` 2–…: no documented maximum |
| Poyo.ai | `grok-imagine-image-quality` | `reference-image-edit` | `n` 2–…: no documented maximum |
<!-- /catalog:coverage -->

## Provider-unsupported pairs

Keys whose provider's own page shows it does not support them, each with that evidence: the page, its digest, the line and the date it was read. They do not block the tag, and the release notes list them.

<!-- catalog:coverage unsupported-pairs -->
| Provider | ID | Operation | Reason | Evidence |
| --- | --- | --- | --- | --- |
| ToAPIs | `doubao-seedream-5-0-pro` | `sequential-image-set` | provider-unsupported: ToAPIs says sequential multi-image generation is not supported | https://docs.toapis.com/docs/en/api-reference/images/seedream-5.0-pro/generation.md (sha256 23663c392970a3a054edd9d98577769d44241fd1dc13aee142955956bf53fb0b) line 174, observed 2026-12-04: "Sequential multi-image generation (`sequential_image_generation`, `sequential_image_generation_options`), streaming (`stream=true`), and web search (`tools`) are not supported." |
| ToAPIs | `gemini-3-pro-image-preview-vip` | `text-to-image` | provider-unsupported: ToAPIs retired the ID | https://docs.toapis.com/docs/en/api-reference/images/gemini-3-pro-image-vip/generation.md (sha256 2b33d623a5244aa603cc77fc0e10e889864efd6cb8bb14b0ec6e38166fc84c4e) line 13, observed 2026-12-04: "**Deprecation Notice:** `gemini-3-pro-image-preview-vip` has been retired from the active model catalog. Please migrate to [Official](/docs/en/api-reference/images/gemini-3-pro-image-official/generation) (`gemini-3-pro-image-official`, token billing with native controls and Search grounding) or [Standard](/docs/en/api-reference/images/gemini-3-pro-image/generation) (`gemini-3-pro-image-preview`)." |
| ToAPIs | `gemini-3-pro-image-preview-vip` | `reference-image-edit` | provider-unsupported: ToAPIs retired the ID | https://docs.toapis.com/docs/en/api-reference/images/gemini-3-pro-image-vip/generation.md (sha256 2b33d623a5244aa603cc77fc0e10e889864efd6cb8bb14b0ec6e38166fc84c4e) line 13, observed 2026-12-04: "**Deprecation Notice:** `gemini-3-pro-image-preview-vip` has been retired from the active model catalog. Please migrate to [Official](/docs/en/api-reference/images/gemini-3-pro-image-official/generation) (`gemini-3-pro-image-official`, token billing with native controls and Search grounding) or [Standard](/docs/en/api-reference/images/gemini-3-pro-image/generation) (`gemini-3-pro-image-preview`)." |
| ToAPIs | `gemini-3.1-flash-image-preview-vip` | `text-to-image` | provider-unsupported: ToAPIs retired the ID | https://docs.toapis.com/docs/en/api-reference/images/gemini-3.1-flash-vip/generation.md (sha256 43bfd32353fd78d46b0b2254e942821c35c3d2cf0da6c8b996ac0165607003f5) line 13, observed 2026-12-04: "**Deprecation Notice:** `gemini-3.1-flash-image-preview-vip` has been retired from the active model catalog. Please migrate to [Official](/docs/en/api-reference/images/gemini-3.1-flash-official/generation) (`gemini-3.1-flash-image-official`, token billing with native controls and Search grounding) or [Standard](/docs/en/api-reference/images/gemini-3.1-flash/generation) (`gemini-3.1-flash-image-preview`)." |
| ToAPIs | `gemini-3.1-flash-image-preview-vip` | `reference-image-edit` | provider-unsupported: ToAPIs retired the ID | https://docs.toapis.com/docs/en/api-reference/images/gemini-3.1-flash-vip/generation.md (sha256 43bfd32353fd78d46b0b2254e942821c35c3d2cf0da6c8b996ac0165607003f5) line 13, observed 2026-12-04: "**Deprecation Notice:** `gemini-3.1-flash-image-preview-vip` has been retired from the active model catalog. Please migrate to [Official](/docs/en/api-reference/images/gemini-3.1-flash-official/generation) (`gemini-3.1-flash-image-official`, token billing with native controls and Search grounding) or [Standard](/docs/en/api-reference/images/gemini-3.1-flash/generation) (`gemini-3.1-flash-image-preview`)." |
| ToAPIs | `kling-v2-6` | `frame-and-image-reference-to-video` | For ordinary frame generation, ToAPIs only accepts starting and ending frames on this model | https://docs.toapis.com/docs/en/api-reference/videos/kling-2-6/generation.md (sha256 891de742631e9a53fe5945baa08685d60e614da1da486e3e3268fedcd62ee6d5), observed 2026-12-06; line 81: "- `kling-v2-6` only has first-frame and last-frame slots; only the first image is used as the primary/first frame" |
| ToAPIs | `kling-v3` | `frame-and-image-reference-to-video` | For ordinary frame generation, ToAPIs only accepts starting and ending frames on this model | https://docs.toapis.com/docs/en/api-reference/videos/kling-v3/generation.md (sha256 ab1fdbf93bf13b8e3e5f048e19b4abaad488c54cacf096173a8791be972e43c7), observed 2026-12-06; line 82: "- `kling-v3` (non-Omni) only has first-frame and last-frame slots; only the first image is used as `first_frame` (or the character appearance image for motion control)" |
| ToAPIs | `sora-2-vvip` | `text-to-video` | ToAPIs retired legacy sora-2-vvip, and its public catalog does not list it | https://docs.toapis.com/docs/en/api-reference/videos/sora2/generation.md (sha256 4e26a334e3a2e50a06a443666ce350b9259f6a8d72d8c16e8d076d16c66138bb) line 11, observed 2026-12-08: "legacy `sora-2-vvip` is retired" |
| ToAPIs | `sora-2-vvip` | `first-frame-to-video` | ToAPIs retired legacy sora-2-vvip, and its public catalog does not list it | https://docs.toapis.com/docs/en/api-reference/videos/sora2/generation.md (sha256 4e26a334e3a2e50a06a443666ce350b9259f6a8d72d8c16e8d076d16c66138bb) line 11, observed 2026-12-08: "legacy `sora-2-vvip` is retired" |
| ToAPIs | `sora-2-vvip` | `character-reference-to-video` | ToAPIs retired legacy sora-2-vvip, and its public catalog does not list it | https://docs.toapis.com/docs/en/api-reference/videos/sora2/generation.md (sha256 4e26a334e3a2e50a06a443666ce350b9259f6a8d72d8c16e8d076d16c66138bb) line 11, observed 2026-12-08: "legacy `sora-2-vvip` is retired" |

## Operation aliases

Each alias records a documented input form under the inventory key for its canonical operation.

| Provider | ID | Route | Alias | Canonical operation | Evidence |
| --- | --- | --- | --- | --- | --- |
| ToAPIs | `kling-v2-6` | `POST /v1/videos/generations` | `image-reference-to-video` | ToAPIs `kling-v2-6` `POST /v1/videos/generations` `first-frame-to-video` | https://docs.toapis.com/docs/en/api-reference/videos/kling-2-6/generation.md (sha256 891de742631e9a53fe5945baa08685d60e614da1da486e3e3268fedcd62ee6d5), observed 2026-12-06; line 102: "- `reference` / `reference_image`: accepted as primary/start image"; line 106: "`last_frame` is only sent when explicitly declared in `image_with_roles`; the system never infers it from `reference_images[1]`. If both `reference_images` and `image_with_roles` are provided, `reference_images[0]` takes precedence over `first_frame`."; line 151: "\| `reference_images` / `image_urls` \| Uses the first image as the image-to-video start frame; never infers last frame \|" |
| ToAPIs | `kling-v3` | `POST /v1/videos/generations` | `image-reference-to-video` | ToAPIs `kling-v3` `POST /v1/videos/generations` `first-frame-to-video` | https://docs.toapis.com/docs/en/api-reference/videos/kling-v3/generation.md (sha256 ab1fdbf93bf13b8e3e5f048e19b4abaad488c54cacf096173a8791be972e43c7), observed 2026-12-06; line 103: "- `reference` / `reference_image`: accepted as primary/start frame"; line 107: "`last_frame` is only sent when explicitly declared in `image_with_roles`; the system never infers it from `reference_images[1]`. If both `reference_images` and `image_with_roles` are provided, `reference_images[0]` takes precedence over `first_frame`."; line 203: "\| `reference_images` / `image_urls` \| Uses the first image as `first_frame`; never infers `last_frame` \|" |
<!-- /catalog:coverage -->

## Option classes in the pinned schemas

Generated by `catalog:coverage` from the derived rows (`poyo-rows.json`) and the typed ToAPIs rows (G10a). Each ID lists, by provider, the creator options whose path is blocked by more than its row's slice: a construct, an unresolved domain, a composer gap or an open question. Options waiting only for their slice are counted in the summary above. Fixed values (the D4 `false`, a pinned `n: 1`) are not options.

<!-- catalog:coverage option-gaps -->
| ID | Options beyond the row's slice |
| --- | --- |
| Poyo.ai `create-music-video` | `audio_id`, `task_id`: domain only in prose: Phase 3 prerequisites |
| Poyo.ai `flux-2-flex` | `prompt`, `resolution`, `size`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `flux-2-flex-edit` | `prompt`, `resolution`, `size`, `image_urls`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `flux-2-pro` | `prompt`, `resolution`, `size`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `flux-2-pro-edit` | `prompt`, `resolution`, `size`, `image_urls`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `flux-3-klein` | `prompt`: question 10: prompt limit not documented |
| Poyo.ai `flux-3-klein-edit` | `prompt`: question 10: prompt limit not documented |
| Poyo.ai `flux-3-max/image-to-video` | `prompt`: question 10: prompt limit not documented; `aspect_ratio × resolution`: question 11: 1080p × auto: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 21:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 2:1: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 16:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 4:3: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 1:1: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 3:4: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 9:16: no starting-frame shape fits Gallery's limits at this tier |
| Poyo.ai `flux-3-max/keyframes-to-video` | `aspect_ratio`, `duration`, `resolution`, `sound`: required input uses keyframes nested object; `prompt`: question 10: prompt limit not documented |
| Poyo.ai `flux-3-max/text-to-video` | `prompt`: question 10: prompt limit not documented; `aspect_ratio × resolution`: question 11: 1080p × 21:9: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × 2:1: no stated frame |
| Poyo.ai `flux-3/extend-video` | `prompt`: question 10: prompt limit not documented |
| Poyo.ai `flux-3/first-last-frame-to-video` | `prompt`: question 10: prompt limit not documented; `aspect_ratio × resolution`: question 11: 720p × auto: Poyo.ai does not say this value follows the starting frame; `aspect_ratio × resolution`: question 11: 1080p × auto: Poyo.ai does not say this value follows the starting frame; `aspect_ratio × resolution`: 1080p × 21:9: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: 1080p × 2:1: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: 1080p × 16:9: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: question 11: 1080p × 4:3: the stated frame is the text mode's; `aspect_ratio × resolution`: question 11: 1080p × 1:1: the stated frame is the text mode's; `aspect_ratio × resolution`: question 11: 1080p × 3:4: the stated frame is the text mode's; `aspect_ratio × resolution`: 1080p × 9:16: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame) |
| Poyo.ai `flux-3/image-to-video` | `prompt`: question 10: prompt limit not documented; `aspect_ratio × resolution`: question 11: 720p × auto: Poyo.ai does not say this value follows the starting frame; `aspect_ratio × resolution`: question 11: 1080p × auto: Poyo.ai does not say this value follows the starting frame; `aspect_ratio × resolution`: 1080p × 21:9: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: 1080p × 2:1: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: 1080p × 16:9: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: question 11: 1080p × 4:3: the stated frame is the text mode's; `aspect_ratio × resolution`: question 11: 1080p × 1:1: the stated frame is the text mode's; `aspect_ratio × resolution`: question 11: 1080p × 3:4: the stated frame is the text mode's; `aspect_ratio × resolution`: 1080p × 9:16: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame) |
| Poyo.ai `flux-3/keyframes-to-video` | `prompt`: question 10: prompt limit not documented |
| Poyo.ai `flux-3/text-to-video` | `prompt`: question 10: prompt limit not documented; `aspect_ratio × resolution`: question 11: 720p × auto: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × auto: no stated frame; `aspect_ratio × resolution`: 1080p × 21:9: over Gallery's video frame limits; `aspect_ratio × resolution`: 1080p × 2:1: over Gallery's video frame limits; `aspect_ratio × resolution`: 1080p × 16:9: over Gallery's video frame limits; `aspect_ratio × resolution`: 1080p × 9:16: over Gallery's video frame limits |
| Poyo.ai `flux-dev` | `n`: question 11: no documented maximum; counts above 1 are left out; `prompt`: question 10: prompt limit not documented; `size`: uses oneOf |
| Poyo.ai `flux-kontext-max` | `output_format`, `prompt`, `size`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `flux-kontext-max-edit` | `output_format`, `prompt`, `size`, `image_urls`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `flux-kontext-pro` | `output_format`, `prompt`, `size`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `flux-kontext-pro-edit` | `output_format`, `prompt`, `size`, `image_urls`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `flux-schnell` | `n`: question 11: no documented maximum; counts above 1 are left out; `prompt`: question 10: prompt limit not documented; `size`: uses oneOf |
| Poyo.ai `gemini-omni-1.1-flash` | `aspect_ratio × resolution`: question 11: 4k × 16:9: no stated frame; `aspect_ratio × resolution`: question 11: 4k × 9:16: no stated frame |
| Poyo.ai `gemini-omni-1.2-flash` | `aspect_ratio × resolution`: question 11: 4k × 16:9: no stated frame; `aspect_ratio × resolution`: question 11: 4k × 9:16: no stated frame; `aspect_ratio`, `duration`, `prompt`, `resolution`: schema uses x-server-validation |
| Poyo.ai `generate-music-cover` | `task_id`: domain only in prose: Phase 3 prerequisites |
| Poyo.ai `gpt-4o-image` | `image_urls`: question 11: Poyo.ai does not document how many references this model accepts |
| Poyo.ai `gpt-4o-image-edit` | `image_urls`: question 11: Poyo.ai does not document how many references this model accepts; `n`: P3 · multi-output and image sets |
| Poyo.ai `gpt-image-1.5` | `image_urls`: question 11: Poyo.ai does not document how many references this model accepts |
| Poyo.ai `gpt-image-1.5-edit` | `image_urls`: question 11: Poyo.ai does not document how many references this model accepts; `n`: P3 · multi-output and image sets |
| Poyo.ai `gpt-image-2` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| Poyo.ai `gpt-image-2-edit` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `image_urls`: question 11: Poyo.ai does not document how many references this model accepts |
| Poyo.ai `gpt-image-2.5-fixed` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `prompt`, `resolution`, `size`, `version`, `image_urls`: no evidence of one output: question 9 |
| Poyo.ai `gpt-image-2.5-flare` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `size`: question 8: Poyo.ai's sources disagree whether these values combine; `background`, `output_format`, `prompt`, `quality`, `resolution`, `size`, `image_urls`: no evidence of one output: question 9 |
| Poyo.ai `gpt-image-2.5-sunburst` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `size`: question 8: Poyo.ai's sources disagree whether these values combine; `background`, `output_format`, `prompt`, `quality`, `resolution`, `size`, `image_urls`: no evidence of one output: question 9 |
| Poyo.ai `gpt-image-2.6-fixed` | `resolution`: question 7: only the catalog lists it, and the other is closed; `prompt`, `size`, `version`, `image_urls`: no evidence of one output: question 9 |
| Poyo.ai `gpt-image-2.6-flare` | `output_format`: question 8: the catalog and the API schema disagree; `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `size`: question 8: Poyo.ai's sources disagree whether these values combine; `background`, `complexity`, `moderation`, `output_compression`, `output_format`, `prompt`, `quality`, `resolution`, `size`, `image_urls`: no evidence of one output: question 9 |
| Poyo.ai `gpt-image-2.6-sunburst` | `output_format`: question 8: the catalog and the API schema disagree; `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `size`: question 8: Poyo.ai's sources disagree whether these values combine; `background`, `complexity`, `moderation`, `output_compression`, `output_format`, `prompt`, `quality`, `resolution`, `size`, `image_urls`: no evidence of one output: question 9 |
| Poyo.ai `grok-imagine` | `aspect_ratio`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `grok-imagine-image` | `prompt`, `size`, `image_urls`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `grok-imagine-image-quality` | `n`: question 11: no documented maximum; counts above 1 are left out; `prompt`: question 10: prompt limit not documented |
| Poyo.ai `grok-imagine-video-1.5` | `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `h3-max` | `aspect_ratio × resolution`: question 11: 1080p × 4:3: 1080p is an area tier: this ratio may come out at 1664×1248, over the area cap; `aspect_ratio × resolution`: question 11: 1080p × 3:4: 1080p is an area tier: this ratio may come out at 1664×1248, over the area cap; `resolution`: question 11: 1080p × no ratio: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: 1080p × 21:9: over Gallery's video frame limits; `aspect_ratio × resolution`: question 11: 480p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 768p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × adaptive: no stated frame |
| Poyo.ai `h3-max-turbo` | `aspect_ratio × resolution`: question 11: 1080p × 21:9: no stated frame; `resolution`: question 11: 1080p × no ratio: no starting-frame shape fits Gallery's limits at this tier |
| Poyo.ai `hailuo-02` | `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `hailuo-03` | `aspect_ratio`, `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `hailuo-2.3` | `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `happy-horse` | `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `happy-horse-1.1` | `aspect_ratio × resolution`: question 11: 1080p × 21:9: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × 9:21: no stated frame; `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `heygen-avatar-6` | `aspect_ratio`, `prompt`, `resolution`, `text`: schema uses oneOf in allOf, x-server-validation; `avatar`, `voice`: domain only in prose: Phase 3 audio and avatars |
| Poyo.ai `heygen-avatar-6-turbo` | `aspect_ratio`, `prompt`, `resolution`, `text`: schema uses oneOf in allOf, x-server-validation; `avatar`, `voice`: domain only in prose: Phase 3 audio and avatars |
| Poyo.ai `ideogram-v4.5-edit` | `n`: P3 · multi-output and image sets |
| Poyo.ai `ideogram-v4.6-edit` | `n`: P3 · multi-output and image sets |
| Poyo.ai `ideogram-vector-1.0/image-to-vector` | `mode`: required input uses image_urls oneOf |
| Poyo.ai `ideogram-vector-1.0/text-to-vector` | `n`: P3 · multi-output and image sets |
| Poyo.ai `kling-2.1/pro` | `negative_prompt`: question 10: prompt limit not documented |
| Poyo.ai `kling-2.1/standard` | `negative_prompt`: question 10: prompt limit not documented |
| Poyo.ai `kling-2.5-turbo-pro` | `aspect_ratio`: question 11: domain not documented; `negative_prompt`: question 10: prompt limit not documented |
| Poyo.ai `kling-3.0-motion-control` | `kling_elements`: P3 · character and object elements |
| Poyo.ai `kling-3.0-turbo/pro` | `aspect_ratio`, `duration`, `prompt`: no evidence of one output |
| Poyo.ai `kling-3.0-turbo/standard` | `aspect_ratio`, `duration`, `prompt`: no evidence of one output |
| Poyo.ai `kling-3.0/4K` | `duration`, `prompt`, `sound`: no evidence of one output; `kling_elements`: P3 · character and object elements |
| Poyo.ai `kling-3.0/pro` | `aspect_ratio`, `duration`, `prompt`, `sound`: no evidence of one output; `kling_elements`: P3 · character and object elements |
| Poyo.ai `kling-3.0/standard` | `aspect_ratio`, `duration`, `prompt`, `sound`: no evidence of one output; `kling_elements`: P3 · character and object elements |
| Poyo.ai `kling-4.0` | `aspect_ratio`, `duration`, `dynamic_range`, `prompt`, `resolution`: schema uses oneOf in allOf, items in allOf, const in allOf, x-server-validation; no evidence of one output; `duration`, `dynamic_range`, `prompt`, `resolution`, `aspect_ratio`, `reference_image_urls`: schema uses oneOf in allOf, items in allOf, const in allOf, x-server-validation; `kling_elements`: P3 · character and object elements |
| Poyo.ai `kling-4.0-flash` | `kling_elements`: P3 · character and object elements; `aspect_ratio × resolution`: question 11: 720p × auto: no stated frame; `aspect_ratio`, `duration`, `prompt`, `resolution`: schema uses x-server-validation |
| Poyo.ai `kling-4.0-image` | `resolution`: question 11: 8K: output size documented only at 1:1; Review states Gallery's limit; `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `kling_elements`: P3 · character and object elements |
| Poyo.ai `kling-o1-image-edit` | `elements`: P3 · character and object elements |
| Poyo.ai `kling-o3-image` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `elements`: P3 · character and object elements |
| Poyo.ai `kling-o3-image-edit` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `elements`: P3 · character and object elements |
| Poyo.ai `kling-o3/4K` | `aspect_ratio`, `duration`, `prompt`, `sound`: no evidence of one output; `aspect_ratio`: question 11: Poyo.ai does not document this model's video frame size; `kling_elements`: P3 · character and object elements |
| Poyo.ai `kling-o3/pro` | `aspect_ratio`: question 11: Poyo.ai does not document this model's video frame size; `kling_elements`: P3 · character and object elements |
| Poyo.ai `kling-o3/standard` | `aspect_ratio`: question 11: Poyo.ai does not document this model's video frame size; `kling_elements`: P3 · character and object elements |
| Poyo.ai `ltx-2.5-fast` | `aspect_ratio × resolution`: 1440p × auto: over Gallery's video frame limits; `aspect_ratio × resolution`: 4k × auto: over Gallery's video frame limits; `aspect_ratio × resolution`: 1440p × 16:9: over Gallery's video frame limits; `aspect_ratio × resolution`: 4k × 16:9: over Gallery's video frame limits; `aspect_ratio × resolution`: 1440p × 9:16: over Gallery's video frame limits; `aspect_ratio × resolution`: 4k × 9:16: over Gallery's video frame limits; `aspect_ratio × resolution`: question 11: 1080p × auto: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1440p × auto: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 4k × auto: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 16:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: 1440p × 16:9: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: 4k × 16:9: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: question 11: 1080p × 9:16: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: 1440p × 9:16: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: 4k × 9:16: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio`, `camera_motion`, `duration`, `fps`, `generate_audio`, `prompt`, `resolution`: schema uses x-server-validation |
| Poyo.ai `ltx-2.5-pro` | `aspect_ratio × resolution`: question 11: 1080p × auto: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 16:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 9:16: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio`, `camera_motion`, `duration`, `fps`, `generate_audio`, `prompt`, `resolution`: schema uses x-server-validation |
| Poyo.ai `nano-banana` | `prompt`, `size`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `nano-banana-2` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| Poyo.ai `nano-banana-2-edit` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `image_urls`: question 11: Poyo.ai does not document how many references this model accepts |
| Poyo.ai `nano-banana-2-lite` | `prompt`: question 10: prompt limit not documented; `size`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `nano-banana-2-lite-edit` | `prompt`: question 10: prompt limit not documented; `size`, `image_urls`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `nano-banana-2-new` | `google_search`, `prompt`, `resolution`, `size`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `nano-banana-2-new-edit` | `google_search`, `prompt`, `resolution`, `size`, `image_urls`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `nano-banana-2-official` | `google_search`, `output_format`, `prompt`, `resolution`, `seed`, `size`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `nano-banana-2-official-edit` | `google_search`, `output_format`, `prompt`, `resolution`, `seed`, `size`, `image_urls`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `nano-banana-2.1` | `prompt`, `resolution`, `size`, `image_urls`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `nano-banana-edit` | `prompt`, `size`, `image_urls`: no evidence of one output (page reviewed, silent) |
| Poyo.ai `nano-banana-pro` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| Poyo.ai `nano-banana-pro-edit` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| Poyo.ai `omni-flash` | `aspect_ratio`, `resolution`: question 11: Poyo.ai does not document this model's video frame size; `image_urls`: reference role not quoted |
| Poyo.ai `omnihuman-2.0` | `prompt`: question 10: prompt limit not documented |
| Poyo.ai `pixverse-v6-max` | `aspect_ratio × resolution`: question 11: 1080p × 21:9: no stated frame; `resolution`: question 11: 1080p × no ratio: no starting-frame shape fits Gallery's limits at this tier |
| Poyo.ai `poyo-ai/image-translator` | `protect_text`, `synthesis_on_image`, `translate_on_image`: question 7: only the catalog lists it, and the other is closed; `source_language`, `target_language`: question 6: domain only in prose |
| Poyo.ai `poyo-ai/video-translator` | `remove_bg_audio`, `voice_role_id`, `wy_need_text`: question 7: only the catalog lists it, and the other is closed; `source_language`, `target_language`: domain only in prose: Phase 3 source-video work |
| Poyo.ai `qwen-image-2.1` | `seed`: question 11: no documented maximum; `background`, `output_format`, `prompt`, `prompt_extend`, `resolution`, `seed`, `size`, `image_urls`: no evidence of one output: question 9 |
| Poyo.ai `qwen-image-3` | `negative_prompt`, `output_format`, `prompt`, `prompt_extend`, `resolution`, `seed`, `size`, `image_urls`: no evidence of one output: question 6 |
| Poyo.ai `qwen-image-3-pro` | `negative_prompt`, `output_format`, `prompt`, `prompt_extend`, `resolution`, `seed`, `size`, `image_urls`: no evidence of one output: question 6 |
| Poyo.ai `recraft-v4.1` | `background_color`: uses anyOf; `colors`: uses nested object |
| Poyo.ai `recraft-v4.1-flash` | `background_color`: uses anyOf; `colors`: uses nested object |
| Poyo.ai `recraft-v4.1-pro` | `background_color`: uses anyOf; `colors`: uses nested object |
| Poyo.ai `recraft-v4.1-pro-vector` | `background_color`: uses anyOf; `colors`: uses nested object |
| Poyo.ai `recraft-v4.1-vector` | `background_color`: uses anyOf; `colors`: uses nested object |
| Poyo.ai `runway-gen-4.5` | `seed`: question 11: no documented maximum; `aspect_ratio`: question 11: no tier × 4:3: no documented frame bound; `aspect_ratio`: question 11: no tier × 3:4: no documented frame bound; `aspect_ratio`: question 11: no tier × 1:1: no documented frame bound; `aspect_ratio`: question 11: no tier × 21:9: no documented frame bound; `aspect_ratio`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `seedance-1.0-pro` | `resolution`: 1080p × no ratio: bound over Gallery's video frame limits; `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `seedance-1.5-pro` | `aspect_ratio × resolution`: question 11: 1080p × 21:9: no stated frame |
| Poyo.ai `seedance-2` | `aspect_ratio × resolution`: question 11: 480p × auto: no stated frame; `aspect_ratio × resolution`: question 11: 720p × auto: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × auto: no stated frame; `aspect_ratio × resolution`: D6 codec: 10-bit HEVC or HDR; `aspect_ratio × resolution`: 1080p × 21:9: over Gallery's video frame limits; `aspect_ratio × resolution`: question 11: 480p × auto: Poyo.ai does not say this value follows the starting frame; `aspect_ratio × resolution`: question 11: 720p × auto: Poyo.ai does not say this value follows the starting frame; `aspect_ratio × resolution`: question 11: 1080p × auto: Poyo.ai does not say this value follows the starting frame; `aspect_ratio × resolution`: question 11: 1080p × 1:1: the stated frame is the text mode's; `aspect_ratio × resolution`: 1080p × 21:9: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: 1080p × 4:3: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: 1080p × 3:4: over Gallery's video frame limits (text-mode frame; image mode follows the starting frame); `aspect_ratio × resolution`: question 11: 1080p × 16:9: the stated frame is the text mode's; `aspect_ratio × resolution`: question 11: 1080p × 9:16: the stated frame is the text mode's; `aspect_ratio × resolution`: 1080p × 4:3: over Gallery's video frame limits; `aspect_ratio × resolution`: 1080p × 3:4: over Gallery's video frame limits; `aspect_ratio`, `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `seedance-2-fast` | `aspect_ratio × resolution`: question 11: 480p × auto: no stated frame; `aspect_ratio × resolution`: question 11: 720p × auto: no stated frame; `aspect_ratio × resolution`: question 11: 480p × auto: Poyo.ai does not say this value follows the starting frame; `aspect_ratio × resolution`: question 11: 720p × auto: Poyo.ai does not say this value follows the starting frame |
| Poyo.ai `seedance-2-mini` | `aspect_ratio × resolution`: question 11: 480p × auto: no stated frame; `aspect_ratio × resolution`: question 11: 720p × auto: no stated frame; `aspect_ratio × resolution`: question 11: 480p × auto: Poyo.ai does not say this value follows the starting frame; `aspect_ratio × resolution`: question 11: 720p × auto: Poyo.ai does not say this value follows the starting frame; `aspect_ratio`, `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `seedance-2.5` | `prompt`: question 10: prompt limit not documented; `aspect_ratio × resolution`: question 11: 480p × auto: no stated frame; `aspect_ratio × resolution`: question 11: 720p × auto: no stated frame; `aspect_ratio × resolution`: D6 codec: 10-bit HEVC or HDR; `resolution`, `aspect_ratio`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `seedance-2.5-flash` | `prompt`: question 10: prompt limit not documented; `aspect_ratio × resolution`: question 11: 480p × auto: no stated frame; `aspect_ratio × resolution`: question 11: 720p × auto: no stated frame |
| Poyo.ai `seedream-4` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| Poyo.ai `seedream-4-edit` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| Poyo.ai `seedream-4.5` | `n`: question 8: the catalog and the API schema disagree; `size`: question 11: 4K: output size not documented; Review states Gallery's limit; `size`: question 11: custom sizes: no documented range or tier |
| Poyo.ai `seedream-4.5-edit` | `n`: question 8: the catalog and the API schema disagree; `size`: question 11: 4K: output size not documented; Review states Gallery's limit; `size`: question 11: custom sizes: no documented range or tier |
| Poyo.ai `seedream-5.0-flash-edit` | `output_format`, `prompt`, `resolution`, `size`, `image_urls`: no evidence of one output: question 9 |
| Poyo.ai `seedream-5.0-lite` | `size`: question 11: custom sizes: no documented range or tier |
| Poyo.ai `seedream-5.0-lite-edit` | `size`: question 11: custom sizes: no documented range or tier |
| Poyo.ai `seedream-5.0-pro` | `prompt`: question 10: prompt limit not documented |
| Poyo.ai `seedream-5.0-pro-edit` | `prompt`: question 10: prompt limit not documented |
| Poyo.ai `sync-lipsync-3` | `sync_mode`: schema uses oneOf, x-server-validation; required input uses audio_url x-audio-duration-seconds |
| Poyo.ai `veo3.1-fast` | `prompt`: question 10: prompt limit not documented; `aspect_ratio × resolution`: question 11: 4k × 16:9: no stated frame; `aspect_ratio × resolution`: question 11: 4k × 9:16: no stated frame; `aspect_ratio`, `resolution`: question 11: Poyo.ai does not document this model's video frame size; `aspect_ratio × resolution`: question 11: 1080p × 16:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 4k × 16:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 9:16: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 4k × 9:16: no starting-frame shape fits Gallery's limits at this tier; `image_urls`: reference role not quoted |
| Poyo.ai `veo3.1-fast-official` | `prompt`: question 10: prompt limit not documented; `aspect_ratio`, `resolution`: question 11: Poyo.ai does not document this model's video frame size; `duration`: question 11: no documented maximum; `image_urls`: reference role not quoted |
| Poyo.ai `veo3.1-lite` | `prompt`: question 10: prompt limit not documented; `aspect_ratio × resolution`: 4k × 16:9: over Gallery's video frame limits; `aspect_ratio × resolution`: question 11: 4k × 9:16: no stated frame |
| Poyo.ai `veo3.1-lite-official` | `prompt`: question 10: prompt limit not documented; `aspect_ratio`, `resolution`: question 11: Poyo.ai does not document this model's video frame size; `duration`: question 11: no documented maximum |
| Poyo.ai `veo3.1-quality` | `prompt`: question 10: prompt limit not documented; `aspect_ratio × resolution`: question 11: 4k × 16:9: no stated frame; `aspect_ratio × resolution`: question 11: 4k × 9:16: no stated frame; `aspect_ratio`, `resolution`: question 11: Poyo.ai does not document this model's video frame size; `aspect_ratio × resolution`: question 11: 1080p × 16:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 4k × 16:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 9:16: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 4k × 9:16: no starting-frame shape fits Gallery's limits at this tier |
| Poyo.ai `veo3.1-quality-official` | `prompt`: question 10: prompt limit not documented; `aspect_ratio`, `resolution`: question 11: Poyo.ai does not document this model's video frame size; `duration`: question 11: no documented maximum; `image_urls`: reference role not quoted |
| Poyo.ai `vidu-q4` | `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `wan-2.7-image` | `seed`: question 11: no documented maximum; `size`: uses oneOf |
| Poyo.ai `wan-2.7-image-pro` | `seed`: question 11: no documented maximum; `size`: uses oneOf |
| Poyo.ai `wan2.2-image-to-video-fast` | `resolution`: question 11: Poyo.ai does not document this model's video frame size; `seed`: question 11: no documented maximum |
| Poyo.ai `wan2.2-text-to-video-fast` | `seed`: question 11: no documented maximum |
| Poyo.ai `wan2.5-image-to-video` | `audio`: question 11: domain not documented; `negative_prompt`: question 10: prompt limit not documented; `resolution`: question 11: Poyo.ai does not document this model's video frame size; `seed`: question 11: no documented maximum |
| Poyo.ai `wan2.5-text-to-video` | `audio`: question 11: domain not documented; `negative_prompt`: question 10: prompt limit not documented; `seed`: question 11: no documented maximum |
| Poyo.ai `wan2.6-image-to-video` | `resolution`: question 11: Poyo.ai does not document this model's video frame size |
| Poyo.ai `wan2.7-edit-video` | `audio_setting`: domain only in prose: Phase 3 source-video work; `duration`: question 11: no documented maximum |
| Poyo.ai `wan2.7-image-to-video` | `aspect_ratio × resolution`: question 11: 1080p × 16:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 9:16: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 1:1: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 4:3: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 3:4: no starting-frame shape fits Gallery's limits at this tier |
| Poyo.ai `wan2.7-reference-to-video` | `reference_image_urls`: question 11: Poyo.ai does not document how many references this model accepts |
| Poyo.ai `wan3.0-image-to-video` | `aspect_ratio × resolution`: question 11: 1080p × adaptive: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 16:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 4:3: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 1:1: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 3:4: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 9:16: no starting-frame shape fits Gallery's limits at this tier |
| Poyo.ai `wan3.0-prime-image-to-video` | `aspect_ratio × resolution`: question 11: 1080p × adaptive: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 16:9: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 4:3: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 1:1: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 3:4: no starting-frame shape fits Gallery's limits at this tier; `aspect_ratio × resolution`: question 11: 1080p × 9:16: no starting-frame shape fits Gallery's limits at this tier |
| Poyo.ai `wan3.0-prime-reference-to-video` | `reference_file_urls`, `reference_link_urls`: question file and webpage references (accepted types, who fetches): Q · file and webpage references (accepted types, who fetches); `aspect_ratio × resolution`: question 11: 480p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 720p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × 16:9: no source states reference mode's 1080p frame; held until one does or a paid check measures it; `aspect_ratio × resolution`: question 11: 1080p × 4:3: no source states reference mode's 1080p frame; held until one does or a paid check measures it; `aspect_ratio × resolution`: question 11: 1080p × 1:1: no source states reference mode's 1080p frame; held until one does or a paid check measures it; `aspect_ratio × resolution`: question 11: 1080p × 3:4: no source states reference mode's 1080p frame; held until one does or a paid check measures it; `aspect_ratio × resolution`: question 11: 1080p × 9:16: no source states reference mode's 1080p frame; held until one does or a paid check measures it |
| Poyo.ai `wan3.0-prime-text-to-video` | `aspect_ratio × resolution`: question 11: 480p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 720p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × adaptive: no stated frame |
| Poyo.ai `wan3.0-reference-to-video` | `reference_file_urls`, `reference_link_urls`: question file and webpage references (accepted types, who fetches): Q · file and webpage references (accepted types, who fetches); `aspect_ratio × resolution`: question 11: 480p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 720p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × 16:9: no source states reference mode's 1080p frame; held until one does or a paid check measures it; `aspect_ratio × resolution`: question 11: 1080p × 4:3: no source states reference mode's 1080p frame; held until one does or a paid check measures it; `aspect_ratio × resolution`: question 11: 1080p × 1:1: no source states reference mode's 1080p frame; held until one does or a paid check measures it; `aspect_ratio × resolution`: question 11: 1080p × 3:4: no source states reference mode's 1080p frame; held until one does or a paid check measures it; `aspect_ratio × resolution`: question 11: 1080p × 9:16: no source states reference mode's 1080p frame; held until one does or a paid check measures it |
| Poyo.ai `wan3.0-text-to-video` | `aspect_ratio × resolution`: question 11: 480p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 720p × adaptive: no stated frame; `aspect_ratio × resolution`: question 11: 1080p × adaptive: no stated frame |
| ToAPIs `doubao-seedream-4-0` | `prompt`: question 10: prompt limit not documented; `metadata.resolution`, `size`: question 11: 4K: output size not documented; Review states Gallery's limit; `n`: P3 · multi-output and image sets; `metadata.optimize_prompt_options`: uses nested object |
| ToAPIs `doubao-seedream-4-5` | `prompt`: question 10: prompt limit not documented; `n`: P3 · multi-output and image sets; `metadata.optimize_prompt_options`: uses nested object |
| ToAPIs `doubao-seedream-5-0` | `prompt`: question 10: prompt limit not documented; `n`: P3 · multi-output and image sets; `metadata.tools`, `metadata.optimize_prompt_options`: uses nested object |
| ToAPIs `doubao-seedream-5-0-pro` | `prompt`: question 10: prompt limit not documented; `size`: question 11: which metadata.resolution a pixel size aligns with is undocumented; `metadata.optimize_prompt_options`: uses nested object |
| ToAPIs `doubao-seedream-5-5` | `prompt`: question 10: prompt limit not documented; `optimize_prompt_options`: uses nested object |
| ToAPIs `flux-2-flex` | `prompt`: question 10: prompt limit not documented |
| ToAPIs `flux-2-pro` | `prompt`: question 10: prompt limit not documented |
| ToAPIs `gemini-2.5-flash-image-official` | `prompt`: question 10: prompt limit not documented; `metadata.temperature`, `metadata.topP`: number: question 3; `metadata.maxOutputTokens`: question 11: no documented maximum; `metadata.imageOutputOptions`, `metadata.safetySettings`: uses nested object |
| ToAPIs `gemini-2.5-flash-image-preview` | `prompt`: question 10: prompt limit not documented; `metadata.orientation`: question 11: how orientation and a ratio size combine is undocumented |
| ToAPIs `gemini-3-pro-image-official` | `prompt`: question 10: prompt limit not documented; `metadata.temperature`, `metadata.topP`: number: question 3; `metadata.maxOutputTokens`: question 11: no documented maximum; `metadata.resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `metadata.imageOutputOptions`, `metadata.thinkingConfig`, `metadata.safetySettings`: uses nested object |
| ToAPIs `gemini-3-pro-image-preview` | `prompt`: question 10: prompt limit not documented; `metadata.resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `metadata.orientation`: question 11: how orientation and a ratio size combine is undocumented |
| ToAPIs `gemini-3.1-flash-image-official` | `prompt`: question 10: prompt limit not documented; `metadata.temperature`, `metadata.topP`: number: question 3; `metadata.maxOutputTokens`: question 11: no documented maximum; `metadata.resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `metadata.imageOutputOptions`, `metadata.thinkingConfig`, `metadata.safetySettings`: uses nested object |
| ToAPIs `gemini-3.1-flash-image-preview` | `prompt`: question 10: prompt limit not documented; `metadata.resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| ToAPIs `gemini-nano-banana-2.1` | `prompt`: question 10: prompt limit not documented; `metadata.resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| ToAPIs `gemini-nano-banana-2.1-official` | `prompt`: question 10: prompt limit not documented; `metadata.resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `metadata.systemInstruction`: question 6: free text: question 6; `metadata.safetySettings`, `metadata.imageOutputOptions`, `metadata.thinkingConfig`: uses nested object; `metadata.maxOutputTokens`: question 11: no documented maximum |
| ToAPIs `gpt-image-2.5-flare` | `size`: question 11: ratio names given as examples only; `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| ToAPIs `gpt-image-2.5-flare-official` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| ToAPIs `gpt-image-2.5-sunburst` | `size`: question 11: ratio names given as examples only; `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| ToAPIs `gpt-image-2.5-sunburst-official` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| ToAPIs `gpt-image-2.6-flare` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| ToAPIs `gpt-image-2.6-flare-official` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `n`: P3 · multi-output and image sets |
| ToAPIs `gpt-image-2.6-sunburst` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| ToAPIs `gpt-image-2.6-sunburst-official` | `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `n`: P3 · multi-output and image sets |
| ToAPIs `grok-image` | `prompt`: question 10: prompt limit not documented |
| ToAPIs `grok-image-2.0` | `prompt`: question 10: prompt limit not documented |
| ToAPIs `kling-image-4.0` | `prompt`: question 11: the limit depends on the prompt's language (50,000 English, 21,000 other); `resolution`: G13d: ToAPIs documents no 8K output size; `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `n`: P3 · multi-output and image sets; `prompt`: question 11: the prompt limit depends on language and reference count (8–10 references: 10,000 English, 4,200 other) |
| ToAPIs `minimax-h3-image` | `n`: P3 · multi-output and image sets; `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit |
| ToAPIs `qwen-image-3.0` | `prompt`: question 10: character limit not documented; prompts truncate at 4,500 tokens; `size`: question 11: ratio names given as recommended values only; `metadata.negative_prompt`: question 6: free text: question 6 |
| ToAPIs `qwen-image-3.0-pro` | `prompt`: question 10: character limit not documented; prompts truncate at 4,500 tokens; `size`: question 11: ratio names given as recommended values only; `metadata.negative_prompt`: question 6: free text: question 6 |
| ToAPIs `seedance-2-5-flash` | `prompt`: question 10: the page states no prompt limit; Siluet enforces its 4,000-byte envelope; `duration`: question 11: -1 lets the model choose the duration, and no output duration bound is documented; `aspect_ratio`: question 11: the adaptive ratio has no documented output frame bound; `output_format`: Gallery saves only MP4; `return_last_frame`: Gallery cannot save the separate last-frame image; `tools`: uses nested object |
| ToAPIs `seedance-2-ext` | `prompt`: question 10: the page states no prompt limit; Siluet enforces its 4,000-byte envelope |
| ToAPIs `seedance-2-mini` | `prompt`: question 11: the page recommends up to 500 Chinese characters or 1,000 English words; Siluet enforces its 4,000-byte envelope; `duration`: question 11: the sources disagree on Mini Auto support and give no actual output duration bound; `aspect_ratio`: question 11: the adaptive ratio has no documented output frame bound; `return_last_frame`: Gallery cannot save the separate last-frame image; `tools`: uses nested object; `duration`: composer omits -1, 0; `seed`, `watermark`, `real_avatar_group_id`, `video_with_roles`: not offered by the composer; `resolution`: composer omits "480p"; `aspect_ratio`: composer omits "21:9", "4:3", "1:1", "3:4", "9:16"; `image_with_roles`: composer offers 1–1 of 1–9; `audio_with_roles`: composer offers 1–1 of 1–3 |
| ToAPIs `seedance-2.5-ext` | `prompt`: question 10: the page states no prompt limit; Siluet enforces its 4,000-byte envelope |
| ToAPIs `vidu-image` | `size`: question 11: explicit pixel sizes have no documented range; `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `metadata.seed`: question 11: no documented maximum |
| ToAPIs `viduq2-fast` | `size`: question 11: explicit pixel sizes have no documented range; `metadata.seed`: question 11: no documented maximum |
| ToAPIs `viduq2-pro` | `size`: question 11: explicit pixel sizes have no documented range; `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `metadata.seed`: question 11: no documented maximum |
| ToAPIs `viduq3-fast` | `size`: question 11: explicit pixel sizes have no documented range; `resolution`: question 11: 4K: output size not documented; Review states Gallery's limit; `metadata.seed`: question 11: no documented maximum |
| ToAPIs `wan3.0-video` | `prompt`: question 10: the page states no prompt limit; Siluet enforces its 4,000-byte envelope; `duration`: question 11: -1 is smart duration, and no output duration bound is documented; `seed`: question 11: no documented maximum; `metadata.negative_prompt`: question 6: free text: question 6; `resolution × ratio`: 1080p × 21:9: 2,520 × 1,080 by label, over Gallery's video frame limits; `resolution × ratio`: 1080p × 16:9: the recorded 480p frame is 854 × 480, so this frame may exceed 1,920 × 1,080; `resolution × ratio`: 1080p × 9:16: the recorded 480p frame is 854 × 480, so this frame may exceed 1,920 × 1,080; `resolution × ratio`: not offered by the composer |
| ToAPIs `wan3.0-video-prime` | `prompt`: question 10: the page states no prompt limit; Siluet enforces its 4,000-byte envelope; `duration`: question 11: -1 is smart duration, and no output duration bound is documented; `seed`: question 11: no documented maximum; `metadata.negative_prompt`: question 6: free text: question 6; `resolution × ratio`: 1080p × 21:9: 2,520 × 1,080 by label, over Gallery's video frame limits; `resolution × ratio`: 1080p × 16:9: the recorded 480p frame is 854 × 480, so this frame may exceed 1,920 × 1,080; `resolution × ratio`: 1080p × 9:16: the recorded 480p frame is 854 × 480, so this frame may exceed 1,920 × 1,080; `resolution × ratio`: not offered by the composer |
<!-- /catalog:coverage -->

Constructs outside the validator at `ec73207`, each until a reviewed rule covers it. G2a binds the `flux-3-klein` and `flux-3-klein-edit` `size` rule to both schemas:

- `anyOf` whose branches are not `required` lists (5): `background_color`, an RGB object or null, on `recraft-v4.1`, `recraft-v4.1-flash`, `recraft-v4.1-pro`, `recraft-v4.1-pro-vector`, `recraft-v4.1-vector`
- `const` (3): `ideogram-v4.5-edit`, `ideogram-v4.6-edit` (each in its top-level `allOf`), `kling-4.0` (`dynamic_range: hdr`)
- `contains` (2): `kling-4.0`, `kling-4.0-flash`
- `maxContains` (2): `kling-4.0`, `kling-4.0-flash`
- `minContains` (2): `kling-4.0`, `kling-4.0-flash`
- nested objects in an option (5): `colors`, a palette of RGB objects, on the same five Recraft IDs
- `pattern` outside the allowlist, each with its family's typing rule ([spec](SPEC-catalog-engine.md#deriving-and-validating-rows)):
  - `size` on `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`, `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`: G6
  - `size` on `mai-image-2.6`, `mai-image-2.6-flash`, `mai-image-2.7`, `mai-image-2.7-flash`: G6
  - `size`, and the `data:image` alternative on `image_urls`, `reference_image_urls` and `mask_url`, on `ideogram-v4.5-edit`: G6
  - `size` on `ideogram-v4.6` and `ideogram-v4.6-edit`, and the `data:image/<type>;base64,` alternative on `ideogram-v4.6-edit`'s `image_urls`, `reference_image_urls` and `mask_url`: G6, recorded here as data by G2c
  - `WIDTHxHEIGHT` branch of the `size` `oneOf` on `seedream-4.5`, `seedream-4.5-edit`, `seedream-5.0-lite`, `seedream-5.0-lite-edit`: G4 and G5, custom sizes unknown with question 11
- `oneOf` (15): `flux-3-klein`, `flux-3-klein-edit`, `flux-dev`, `flux-schnell`, `seedream-4.5`, `seedream-4.5-edit`, `seedream-5.0-lite`, `seedream-5.0-lite-edit`, `wan-2.7-image`, `wan-2.7-image-pro`, `heygen-avatar-6`, `heygen-avatar-6-turbo`, `kling-4.0`, `kling-4.0-flash`, `sync-lipsync-3`
- `x-server-validation` (8): `gemini-omni-1.2-flash`, `heygen-avatar-6`, `heygen-avatar-6-turbo`, `kling-4.0`, `kling-4.0-flash`, `ltx-2.5-fast`, `ltx-2.5-pro`, `sync-lipsync-3`
- `x-video-duration-seconds` (5): `gemini-omni-1.1-flash`, `gemini-omni-1.2-flash`, `kling-4.0`, `kling-4.0-flash`, `sync-lipsync-3`
- `x-audio-duration-seconds` (3): `ltx-2.5-fast`, `ltx-2.5-pro`, `sync-lipsync-3`

## Poyo.ai OpenAPI specs

Fetched 2026-11-26 from the "OpenAPI Specs" section of the [docs index](https://docs.poyo.ai/llms.txt) (SHA-256 `5b84a6d…`): 175 files, 168 English and 7 Chinese. The Chinese files are digested but not projected; the five Chinese Sora specs match their English ones. 147 English specs name models in `SubmitRequest.model.enum`, covering 210 IDs. The SHA-256 of the `sha256  path` list in index order is `3a830a6…`. A throwaway script kept outside the repository projects each spec's `input` schema, resolving local `$ref`s. A property counts when any `oneOf` or `anyOf` branch lists it, and the input is closed only when every branch is. G2a's projection replaces the script and resolves each model's own branch.

Projection size, measured with a second throwaway script on 2026-11-26: keeping only in-scope IDs' resolved `input` schemas, one copy per distinct schema, plus the 175-file manifest, gives 95 schemas for 157 IDs at `747e5d7` (191,792 bytes canonical, 175,095 without `example` keys) and 98 schemas for 160 IDs at `ec73207` (198,356 and 181,456 bytes). No listed spec uses a remote `$ref`.

| Catalog | In-scope entries | With a spec | REST declares the field | REST closed without it | REST open without it | No spec |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `747e5d7` | 162 | 157 | 31 | 35 | 91 | 5 |
| `ec73207` | 173 | 160 | 31 | 38 | 91 | 13 |

No spec at `747e5d7`: `gpt-image-1-edit-official`, `gpt-image-1-official`, `gpt-image-1.5-edit-official`, `gpt-image-1.5-official`, `veo3.1-extend`, all discovery-only. At `ec73207` also: `recraft-v4.1`, `recraft-v4.1-flash`, `recraft-v4.1-pro`, `recraft-v4.1-pro-vector`, `recraft-v4.1-vector`, `ltx-2.5-fast`, `ltx-2.5-pro`, `sync-lipsync-3`.

Fields one source lists while the other is closed, here catalog fields that a closed REST input does not list. Each is a contradiction for that option: never offered, and unknown with [question 7](SPEC-catalog-engine.md#open-questions).

- `gpt-image-2.6-fixed`: `resolution`
- `poyo-ai/image-translator`: `protect_text`, `synthesis_on_image`, `translate_on_image`
- `poyo-ai/video-translator`: `wy_need_text`, `voice_role_id`, `remove_bg_audio`

`kling-4.0`'s `dynamic_range` was on this list while the pinned `747e5d7` entry was closed without it. At `ec73207` the catalog lists it too, so it leaves question 7 and waits on the `const` and other constructs of its schema.

## Disputed domains

Fields that both the pinned catalog and the model's OpenAPI input list with different limits, found by comparing `enum`, `minimum`, `maximum`, `minItems`, `maxItems`, `minLength` and `maxLength`. The shared domain stays eligible, and the disputed values are unknown with [question 8](SPEC-catalog-engine.md#open-questions). Rows marked *multi* come from a spec that serves several models. G2a resolved each model's own branch where the spec selects one: `ideogram-v4.5`'s generation input agrees with the catalog on `quality` and `size`, so those two rows are gone. The Seedream 4.5 and Ideogram Vector specs share one input across their models, which stays the documented input for each.

| ID | Field | Catalog | OpenAPI input | Disputed |
| --- | --- | --- | --- | --- |
| `seedream-4.5`, `seedream-4.5-edit` (multi) | `n` | 1–15 | 1–6 | 7–15, unknown with question 8; Images offers 2–6 |
| `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst` | `output_format` | gif, jpeg, png, webp | jpeg, png, webp | gif (never offered) |
| `ideogram-vector-1.0/text-to-vector` (multi) | `image_urls` | 1–5 items | no item limits | more than 5 |
| `ideogram-vector-1.0/image-to-vector` (multi) | `image_urls` | 1 item | no item limits | more than 1 |
Sources can also dispute whether two values combine (G6). Siluet refuses each such pair, and `catalog:coverage` lists it here, unknown with question 8, with the schema quote, the catalog billing quote and the pages read:

<!-- catalog:coverage disputed-combinations -->
| ID | Operation | Refused pair | Quotes |
| --- | --- | --- | --- |
| `gpt-image-2.5-flare` | `text-to-image` | size "auto" with resolution "2K", "4K" | schema: auto lets the model choose the size at any resolution and is billed at 1K <br> billing: auto size only supports 1K <br> https://docs.poyo.ai/api-manual/image-series/gpt-image-2-5-flare.md: Explicit `size=auto` lets the model determine the image size (about 1.5 megapixels). It works with any `resolution` and is billed at the `1K` tier. <br> https://poyo.ai/models/gpt-image-2-5 (2026-11-28): Once Size is auto, Resolution shows option "1K" [selected], option "2K" [disabled] and option "4K" [disabled]; a prior 2K resets to 1K. <br> https://poyo.ai/models/gpt-image-2-5/llms.txt (2026-11-28): auto lets the model choose the size at any resolution and is billed at 1K |
| `gpt-image-2.5-sunburst` | `text-to-image` | size "auto" with resolution "2K", "4K" | schema: auto lets the model choose the size at any resolution and is billed at 1K <br> billing: auto size only supports 1K <br> https://docs.poyo.ai/api-manual/image-series/gpt-image-2-5-sunburst.md: Explicit `size=auto` lets the model determine the image size (about 1.5 megapixels). It works with any `resolution` and is billed at the `1K` tier. <br> https://poyo.ai/models/gpt-image-2-5 (2026-11-28): Once Size is auto, Resolution shows option "1K" [selected], option "2K" [disabled] and option "4K" [disabled]; a prior 2K resets to 1K. <br> https://poyo.ai/models/gpt-image-2-5/llms.txt (2026-11-28): auto lets the model choose the size at any resolution and is billed at 1K |
| `gpt-image-2.6-flare` | `text-to-image` | size "auto" with resolution "2K", "4K" | schema: auto lets the model choose the size at any resolution and is billed at 1K <br> billing: auto size only supports 1K <br> https://docs.poyo.ai/api-manual/image-series/gpt-image-2-6-flare.md: Explicit `size=auto` lets the model determine the image size (about 1.5 megapixels). It works with any `resolution` and is billed at the `1K` tier. <br> https://poyo.ai/models/gpt-image-2-6 (2026-11-28): Once Size is auto, Resolution shows option "1K" [selected], option "2K" [disabled] and option "4K" [disabled]; a prior 2K resets to 1K. |
| `gpt-image-2.6-sunburst` | `text-to-image` | size "auto" with resolution "2K", "4K" | schema: auto lets the model choose the size at any resolution and is billed at 1K <br> billing: auto size only supports 1K <br> https://docs.poyo.ai/api-manual/image-series/gpt-image-2-6-sunburst.md: Explicit `size=auto` lets the model determine the image size (about 1.5 megapixels). It works with any `resolution` and is billed at the `1K` tier. <br> https://poyo.ai/models/gpt-image-2-6 (2026-11-28): Once Size is auto, Resolution shows option "1K" [selected], option "2K" [disabled] and option "4K" [disabled]; a prior 2K resets to 1K. |
<!-- /catalog:coverage -->

The re-pin to `ec73207` settled two rows: the catalog now lists `4k` for `kling-4.0` and `seedance-2.5` `resolution`, as their OpenAPI inputs do. `ideogram-v4.6-edit` `reference_image_urls` differs only in the OpenAPI input's explicit `minItems: 0`, which is the JSON Schema default, so both sources accept 0–4 items and it adds no disputed value.

## Prose-only domains

String options that are not free text and whose domain appears only in a description, with no `enum`, `pattern` or `format` in either source at `ec73207`. The IDs added at `ec73207` add none. Each is offered only through a hash-bound reviewed rule that types it; otherwise it has no covered path and Siluet omits it. A row marked "omitted until documented" is unknown with [question 11](SPEC-catalog-engine.md#open-questions).

| IDs | Field | Domain in prose | Path |
| --- | --- | --- | --- |
| `minimax-h3-image` | `size` | ten ratios, `auto` or `WIDTHxHEIGHT` within 655,360–20,000,000 pixels and 1:3–3:1 | typing rule with G6, within G13's 20 MP |
| `gpt-image-2`, `gpt-image-2-edit` | `size` | eleven presets, `auto` or a custom pixel size (the model page: divisible by 16, edge at most 3,840, ratio up to 3:1, 655,360–8,294,400 pixels, `2K` or `4K`) | G5 typing rule offers the presets and checks custom sizes; custom sizes wait for the class with G6, within G13's 20 MP |
| `kling-2.5-turbo-pro` | `aspect_ratio` | none ("Optional aspect ratio string") | omitted until documented · Q11 |
| `wan2.5-text-to-video`, `wan2.5-image-to-video` | `audio` | none beyond the example `background_music` | omitted until documented · Q11 |
| `wan2.7-text-to-video`, `wan2.7-image-to-video`, `wan2.7-reference-to-video` | `audio_setting` | none | omitted until documented · Q11 |
| `poyo-ai/image-translator` | `source_language`, `target_language` | none | Q6 |
| `wan2.7-edit-video` | `audio_setting` | none | P3 source-video work |
| `poyo-ai/video-translator` | `source_language`, `target_language` | none | P3 source-video work |
| `heygen-avatar-6`, `heygen-avatar-6-turbo` | `voice`, `avatar` | names from a linked list | P3 audio and avatars |
| `create-music-video`, `generate-music-cover` | `task_id`, `audio_id` | provider task IDs | P3 prerequisites |

## Prompt limits

Free-text fields (`prompt`, `negative_prompt`, `text` and similar) whose catalog schema and OpenAPI input both state no `maxLength`, derived per row by `catalog:coverage`. G2a read each model's page on 2026-11-26 before assigning [question 10](SPEC-catalog-engine.md#open-questions), "prompt limit not documented": none of them states a limit for these fields. The pages and their SHA-256 are recorded in `scripts/media-catalog/sources/page-reviews.json`. Each takes Siluet's envelope, enforced by Queue. ToAPIs rows list the prompts their own pages leave without a limit (G10a): token counts or recommendations only, and Flux 2's approximate "~4,000 characters", which its composer caps at 4,000.

<!-- catalog:coverage prompt-limits -->
| Provider | Envelope | IDs | Field |
| --- | --- | --- | --- |
| Poyo.ai | 5,000 code points | `flux-3-klein`, `flux-3-klein-edit`, `flux-dev`, `flux-schnell`, `grok-imagine-image-quality`, `nano-banana-2-lite`, `nano-banana-2-lite-edit`, `seedream-5.0-pro`, `seedream-5.0-pro-edit` | `prompt` |
| Poyo.ai | 4,000 UTF-8 bytes | `flux-3-max/image-to-video`, `flux-3-max/keyframes-to-video`, `flux-3-max/text-to-video`, `flux-3/extend-video`, `flux-3/first-last-frame-to-video`, `flux-3/image-to-video`, `flux-3/keyframes-to-video`, `flux-3/text-to-video`, `omnihuman-2.0`, `seedance-2.5`, `seedance-2.5-flash`, `veo3.1-fast`, `veo3.1-fast-official`, `veo3.1-lite`, `veo3.1-lite-official`, `veo3.1-quality`, `veo3.1-quality-official` | `prompt` |
| Poyo.ai | 4,000 UTF-8 bytes | `kling-2.1/pro`, `kling-2.1/standard`, `kling-2.5-turbo-pro`, `wan2.5-image-to-video`, `wan2.5-text-to-video` | `negative_prompt` |
| ToAPIs | 5,000 code points | `doubao-seedream-4-0`, `doubao-seedream-4-5`, `doubao-seedream-5-0`, `doubao-seedream-5-0-pro`, `doubao-seedream-5-5`, `flux-2-flex`, `flux-2-pro`, `gemini-2.5-flash-image-official`, `gemini-2.5-flash-image-preview`, `gemini-3-pro-image-official`, `gemini-3-pro-image-preview`, `gemini-3.1-flash-image-official`, `gemini-3.1-flash-image-preview`, `gemini-nano-banana-2.1`, `gemini-nano-banana-2.1-official`, `grok-image`, `grok-image-2.0`, `qwen-image-3.0`, `qwen-image-3.0-pro` | `prompt` |
| ToAPIs | 4,000 UTF-8 bytes | `seedance-2-5-flash`, `seedance-2-ext`, `seedance-2.5-ext`, `wan3.0-video`, `wan3.0-video-prime` | `prompt` |
<!-- /catalog:coverage -->

Rows that stay byte-limited: the 4,000-byte video rows above, and every ToAPIs video row, including verified `seedance-2-5`, until its descriptor records its page's limit (G11a). Every other video row is checked at its documented limit L in code points and at 4L UTF-8 bytes, which never refuses text within L. `h3-max` and `h3-max-turbo` (50,000) rise with G7. The IDs added at `ec73207` all state a limit: `bria-rmbg-3.0` 2,000, the LTX IDs 5,000, the Recraft IDs and the Ideogram v4.6 IDs 10,000 characters. `sync-lipsync-3` has no free text.

## D4 states after the ledger migration

Counted by exact model ID, because D4 applies per model. The ledger's 151 documented Poyo.ai rows hold 168 IDs at `ec73207` (146 and 159 before G2c). This query gives the fields as `d4/catalogD4`:

```sh
jq '[.providers.poyo.rows[] | select(.contract == "documented") | . as $r | .ids[]
  | "\($r.d4 // "-")/\($r.catalogD4 // "-")"] | group_by(.) | map({(.[0]): length}) | add' \
  docs/media-catalog.v1.json
```

Before G2a it returned `-/-` 89, `-/conflict` 2, `conflict/-` 33, `conflict/unknown` 4, `declared/-` 30, `declared/declared` 1. So 39 IDs carried `conflict`, 31 were declared and 89 had neither.

G2a migrated the ledger, and the same query now returns `closed-absent/-` 39, `declared/-` 31 and `open-absent/-` 89, which the deriver reproduces from the projections. Every `conflict` ID becomes closed-absent, and no ID is a contradiction or a refusal. Over the 162 in-scope catalog entries the split was 37, 31 and 94: the entries add the five open discovery-only IDs and lacked the two closed `ideogram-v4.6` IDs, which were not pinned.

After G2c re-pinned to `ec73207`, the query returns `closed-absent/-` 48, `declared/-` 31 and `open-absent/-` 89. The nine IDs added to the ledger are all closed-absent: `bria-rmbg-3.0` is closed by both schemas, and the eight without an OpenAPI spec by the catalog alone. Over the 173 in-scope entries the split is 48, 31 and 94. ToAPIs rows keep `declared`; each descriptor review sets `open-absent` or `refused` in place of the default `unknown`.

| IDs | Ledger `d4` / `catalogD4` | Pinned catalog | REST input (OpenAPI) | New state |
| --- | --- | --- | --- | --- |
| `gpt-image-2.5-fixed` | conflict / – | closed | closed without it | closed-absent |
| `gpt-image-2.5-flare` | conflict / – | closed | closed without it | closed-absent |
| `gpt-image-2.5-sunburst` | conflict / – | closed | closed without it | closed-absent |
| `gpt-image-2.6-fixed` | conflict / – | closed | closed without it | closed-absent |
| `gpt-image-2.6-flare` | conflict / – | closed | closed without it | closed-absent |
| `gpt-image-2.6-sunburst` | conflict / – | closed | closed without it | closed-absent |
| `ideogram-v4.5` | conflict / – | closed | closed without it | closed-absent |
| `ideogram-v4.5-edit` | conflict / – | closed | closed without it | closed-absent |
| `ideogram-v4.6` | conflict / – | not pinned (closed at `ec73207`) | closed without it | closed-absent |
| `ideogram-v4.6-edit` | conflict / – | not pinned (closed at `ec73207`) | closed without it | closed-absent |
| `ideogram-vector-1.0/image-to-vector` | conflict / – | closed | closed without it | closed-absent |
| `ideogram-vector-1.0/text-to-vector` | conflict / – | closed | closed without it | closed-absent |
| `kling-4.0-image` | conflict / – | closed | closed without it | closed-absent |
| `kling-4.0-long-image` | conflict / – | closed | closed without it | closed-absent |
| `mai-image-2.6` | conflict / – | closed | closed without it | closed-absent |
| `mai-image-2.6-flash` | conflict / – | closed | closed without it | closed-absent |
| `mai-image-2.7` | conflict / – | closed | closed without it | closed-absent |
| `mai-image-2.7-flash` | conflict / – | closed | closed without it | closed-absent |
| `minimax-h3-image` | conflict / – | closed | closed without it | closed-absent |
| `nano-banana-2.1` | conflict / – | closed | closed without it | closed-absent |
| `poyo-ai/image-translator` | conflict / unknown | open | closed without it | closed-absent |
| `flux-3-max/image-to-video` | conflict / – | closed | closed without it | closed-absent |
| `flux-3-max/keyframes-to-video` | conflict / – | closed | closed without it | closed-absent |
| `flux-3-max/text-to-video` | conflict / – | closed | closed without it | closed-absent |
| `gemini-omni-1.1-flash` | – / conflict | closed | open without it | closed-absent |
| `gemini-omni-1.2-flash` | – / conflict | closed | open without it | closed-absent |
| `heygen-avatar-6`, `heygen-avatar-6-turbo` | conflict / – | closed | closed without it | closed-absent |
| `kling-1.6/pro` | conflict / – | closed | closed without it | closed-absent |
| `kling-1.6/standard` | conflict / – | closed | closed without it | closed-absent |
| `kling-4.0` | conflict / – | closed | closed without it | closed-absent |
| `kling-4.0-flash` | conflict / – | closed | closed without it | closed-absent |
| `omnihuman-2.0` | conflict / – | closed | closed without it | closed-absent |
| `pixverse-v6-max` | conflict / – | closed | closed without it | closed-absent |
| `poyo-ai/video-background-removal` | conflict / unknown | open | closed without it | closed-absent |
| `poyo-ai/video-translator` | conflict / unknown | open | closed without it | closed-absent |
| `poyo-ai/video-upscaler` | conflict / unknown | open | closed without it | closed-absent |
| `seedance-2.5` | conflict / – | closed | closed without it | closed-absent |
| `seedance-2.5-flash` | conflict / – | closed | closed without it | closed-absent |

## Recorded gaps

Each is an evidence question until the named source answers it. G2a re-derives option gaps from the projection; these are the ledger's own.

| Provider | Gap | IDs |
| --- | --- | --- |
| Poyo.ai | Exact public REST request and result contract unverified. | `gpt-image-1-edit-official`, `gpt-image-1-official`, `gpt-image-1.5-edit-official`, `gpt-image-1.5-official`, `veo3.1-extend` |
| Poyo.ai | The submit guide's usage prose describes an audio cover, while its summary and result contract describe cover images. | `generate-music-cover` |
| ToAPIs | Billing description additionally mentions 540p/2K but omits them from request values. Acceptance on this variant remains unknown. | `viduq4-preview` |
| ToAPIs | Current availability, operation, aliases, accepted payload and output contract. | `gemini-2.5-flash-image-preview-vip`, `gpt-image-2.5-flare-vip`, `gpt-image-2.5-sunburst-vip`, `grok-imagine-1.0`, `grok-imagine-1.0-edit`, `nano_banana`, `nano_banana_2`, `nano_banana_pro` |
| ToAPIs | Current catalog/key eligibility, alias relationship to 5.0 Pro, layer and sequential options for this ID. | `doubao-seedream-5-0-pro-global` |
| ToAPIs | Dated catalog also assigns image-generation, but Grok Image reference only lists grok-image and grok-image-2.0; exact image request contract unknown. | `grok-imagine-video-official` |
| ToAPIs | Do not inherit base-model edit, duration, resolution, D4 or region availability. Standard/Mini guide examples use the exact global ID while FAQ prose tells readers to use the base ID. The 2.5 global guide links the Seedance 2 family page, which has no global IDs. | `seedance-2-5-global`, `seedance-2-fast-global`, `seedance-2-global`, `seedance-2-mini-global` |
| ToAPIs | Eligibility on a specific account and region, fallback route operation-level coverage (including layer mode), fallback pricing and upstream behavior. | `doubao-seedream-5-5` |
| ToAPIs | Exact alias relationship, request field names and limits, sequential mode and web search for this ID. | `doubao-seedream-5-0-lite` |
| ToAPIs | Exact request, response, reference limit and upload/transport contract. | `gemini-3.1-flash-lite-image-official` |
| ToAPIs | Explicit JSON false enables fallback only when eligible. Mainland China users and China sales regions always keep fallback disabled. This is an eligibility condition, not field rejection. | `wan3.0-video`, `wan3.0-video-prime` |
| ToAPIs | Image output via the advertised openai-video compatibility family is unverified. | `doubao-seedream-4-0`, `doubao-seedream-4-5`, `flux-2-flex`, `flux-2-pro`, `flux-kontext-max`, `flux-kontext-pro`, `gemini-2.5-flash-image-preview`, `gemini-3-pro-image-preview`, `gemini-3.1-flash-image-preview`, `gpt-image-2`, `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`, `gpt-image-2.6-flare-official`, `gpt-image-2.6-sunburst-official` |
| ToAPIs | Image-producing request schema, route, operation and output shape. | `gemini-3.1-pro`, `gemini-3.5-thinking`, `grok-imagine-video-1.5-official`, `grok-imagine-video-official` |
| ToAPIs | Marketplace mentions voice reference but no voice-reference request field is documented. Extend/remix contract unknown for this ID. | `grok-video-1.5` |
| ToAPIs | Minimum valid combinations and whether an image-only or video-only request is accepted remain unclear. | `viduq3-ad`, `viduq3-drama`, `viduq3-mix` |
| ToAPIs | Reference-to-SVG acceptance. | `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst` |
| ToAPIs | Scope of additional reference_images unknown. Page says exactly one input image, yet lists additional refs and seven total; preserve contradiction. Exact image-generation contract unknown despite catalog label. | `grok-imagine-video-1.5-official` |
| ToAPIs | Shared page does not resolve compatible resolutions or reference modes for every official variant. Person-generation safety setting is distinct from D4. | `Veo3.1-fast-official`, `Veo3.1-lite-official`, `Veo3.1-quality-official` |
| ToAPIs | Shared response section says model always MiniMax-H3 despite exact request variant IDs. Preserve submitted model independently. Max with disable_nsfw=true also disables prompt expansion. | `MiniMax-H3`, `MiniMax-H3-Highspeed`, `MiniMax-H3-Lite`, `MiniMax-H3-Max` |
| ToAPIs | Standard and draft-stage parameters document D4; acceptance or effect of disable_nsfw on the final draft_task_id request is unknown. | `seedance-2-5` |
| ToAPIs | The current generation page documents sora-2, sora-2-pro and sora-2-official (lines 11–12 and 41–44, read 2026-12-08) and retires legacy sora-2-vvip. None is in the public catalog. Confirm ongoing access and which variants can create or use a persona. | `sora-2`, `sora-2-pro` |
| ToAPIs | Web marketplace description mentions editing but the model-specific contract excludes video input. | `gemini-omni-1.2-flash-preview` |

## Documented WebP and GIF image inputs

Public links follow the existing wire contract and remain unchecked. Local files need separate exact-key admission. This table does not count additional family × kind items.

<!-- catalog:coverage reference-formats -->
| Provider | ID | Route | Operation | Slot | Format | Transport | Disposition | Pinned input quote and hash |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| poyo | `bria-rmbg-3.0` | `POST /api/generate/submit` | `image-background-removal` | `image_urls` | WebP | Public URL | Offered unchecked | Exactly 1 image URL to cut out. Must be an array. The URL must be a publicly accessible HTTP or HTTPS URL pointing to a JPEG, PNG, WebP, GIF, AVIF, HEIC, or HEIF image. (`1a9ddd809bafa4485cd3b2cb07f51e4c169001e4b58a97f8e6ab688af4e5f52b`) |
| poyo | `bria-rmbg-3.0` | `POST /api/generate/submit` | `image-background-removal` | `image_urls` | WebP | Local file | Offered for still SDR WebP | Exactly 1 image URL to cut out. Must be an array. The URL must be a publicly accessible HTTP or HTTPS URL pointing to a JPEG, PNG, WebP, GIF, AVIF, HEIC, or HEIF image. (`1a9ddd809bafa4485cd3b2cb07f51e4c169001e4b58a97f8e6ab688af4e5f52b`) |
| poyo | `bria-rmbg-3.0` | `POST /api/generate/submit` | `image-background-removal` | `image_urls` | GIF | Public URL | Offered unchecked | Exactly 1 image URL to cut out. Must be an array. The URL must be a publicly accessible HTTP or HTTPS URL pointing to a JPEG, PNG, WebP, GIF, AVIF, HEIC, or HEIF image. (`1a9ddd809bafa4485cd3b2cb07f51e4c169001e4b58a97f8e6ab688af4e5f52b`) |
| poyo | `bria-rmbg-3.0` | `POST /api/generate/submit` | `image-background-removal` | `image_urls` | GIF | Local file | Held — local format unqualified for this key | Exactly 1 image URL to cut out. Must be an array. The URL must be a publicly accessible HTTP or HTTPS URL pointing to a JPEG, PNG, WebP, GIF, AVIF, HEIC, or HEIF image. (`1a9ddd809bafa4485cd3b2cb07f51e4c169001e4b58a97f8e6ab688af4e5f52b`) |
| poyo | `grok-imagine-image` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Public URL | Held — G5; no evidence of one output (page reviewed, silent) | Required for image-to-image. An array containing a single URL string pointing to the reference image. Please provide the URL of the uploaded file; Accepted types: image/jpeg, image/png, image/webp; Max size: 10.0MB (`2b61503034edf937dee169d8f41826ff29039aa394be33c2e7580c0108c42521`) |
| poyo | `grok-imagine-image` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Required for image-to-image. An array containing a single URL string pointing to the reference image. Please provide the URL of the uploaded file; Accepted types: image/jpeg, image/png, image/webp; Max size: 10.0MB (`2b61503034edf937dee169d8f41826ff29039aa394be33c2e7580c0108c42521`) |
| poyo | `ideogram-vector-1.0/image-to-vector` | `POST /api/generate/submit` | `image-to-svg` | `image_urls` | WebP | Public URL | Held — P3 · GIF and SVG output; required input uses image_urls oneOf | ideogram-vector-1.0/text-to-vector: optional. Supply 1-5 publicly accessible HTTP(S) reference images. The first URL is the primary reference. JPEG, PNG, or WebP, up to 10 MB each. Omit this field when there is no reference image.  ideogram-vector-1.0/image-to-vector: required. Supply exactly one publicly accessible HTTP(S) image URL to convert. JPEG, PNG, or WebP, up to 50 MB. (`e420a101c689154810200e98c3f55b2498e1af3a5c89fe1fcf4ebb5771038778`) |
| poyo | `ideogram-vector-1.0/image-to-vector` | `POST /api/generate/submit` | `image-to-svg` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | ideogram-vector-1.0/text-to-vector: optional. Supply 1-5 publicly accessible HTTP(S) reference images. The first URL is the primary reference. JPEG, PNG, or WebP, up to 10 MB each. Omit this field when there is no reference image.  ideogram-vector-1.0/image-to-vector: required. Supply exactly one publicly accessible HTTP(S) image URL to convert. JPEG, PNG, or WebP, up to 50 MB. (`e420a101c689154810200e98c3f55b2498e1af3a5c89fe1fcf4ebb5771038778`) |
| poyo | `ideogram-vector-1.0/text-to-vector` | `POST /api/generate/submit` | `reference-guided-text-to-svg` | `image_urls` | WebP | Public URL | Held — P3 · GIF and SVG output | ideogram-vector-1.0/text-to-vector: optional. Supply 1-5 publicly accessible HTTP(S) reference images. The first URL is the primary reference. JPEG, PNG, or WebP, up to 10 MB each. Omit this field when there is no reference image.  ideogram-vector-1.0/image-to-vector: required. Supply exactly one publicly accessible HTTP(S) image URL to convert. JPEG, PNG, or WebP, up to 50 MB. (`e420a101c689154810200e98c3f55b2498e1af3a5c89fe1fcf4ebb5771038778`) |
| poyo | `ideogram-vector-1.0/text-to-vector` | `POST /api/generate/submit` | `reference-guided-text-to-svg` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | ideogram-vector-1.0/text-to-vector: optional. Supply 1-5 publicly accessible HTTP(S) reference images. The first URL is the primary reference. JPEG, PNG, or WebP, up to 10 MB each. Omit this field when there is no reference image.  ideogram-vector-1.0/image-to-vector: required. Supply exactly one publicly accessible HTTP(S) image URL to convert. JPEG, PNG, or WebP, up to 50 MB. (`e420a101c689154810200e98c3f55b2498e1af3a5c89fe1fcf4ebb5771038778`) |
| poyo | `mai-image-2.6` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Optional 1–5 reference image URLs (JPEG, PNG, or WebP). Must be an array, even for one image. One image is edited; several images are combined. The output is about 1 megapixel and its size follows the reference images. Images larger than 1 megapixel are downscaled first. Each URL must be a publicly accessible HTTP or HTTPS URL. (`b2a2c7ef5fe574045dc0f141e1fbacbb020dd3035f7f3960660517784f00f56b`) |
| poyo | `mai-image-2.6` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional 1–5 reference image URLs (JPEG, PNG, or WebP). Must be an array, even for one image. One image is edited; several images are combined. The output is about 1 megapixel and its size follows the reference images. Images larger than 1 megapixel are downscaled first. Each URL must be a publicly accessible HTTP or HTTPS URL. (`b2a2c7ef5fe574045dc0f141e1fbacbb020dd3035f7f3960660517784f00f56b`) |
| poyo | `mai-image-2.6` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | GIF | Public URL | Offered unchecked | Optional 1-5 public reference image URLs (JPEG, PNG, WebP, or GIF). One image is edited, several are combined. The output is about 1 megapixel and follows the reference images; size and resolution are ignored. Images larger than 1 megapixel are downscaled first. (`2c45cd994a35c86c1011bd69c1ebd23b073af9f6fdef44d82c46237da9b39ae8`) |
| poyo | `mai-image-2.6` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | GIF | Local file | Held — local format unqualified for this key | Optional 1-5 public reference image URLs (JPEG, PNG, WebP, or GIF). One image is edited, several are combined. The output is about 1 megapixel and follows the reference images; size and resolution are ignored. Images larger than 1 megapixel are downscaled first. (`2c45cd994a35c86c1011bd69c1ebd23b073af9f6fdef44d82c46237da9b39ae8`) |
| poyo | `mai-image-2.6-flash` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Optional 1–5 reference image URLs (JPEG, PNG, or WebP). Must be an array, even for one image. One image is edited; several images are combined. The output is about 1 megapixel and its size follows the reference images. Images larger than 1 megapixel are downscaled first. Each URL must be a publicly accessible HTTP or HTTPS URL. (`b2a2c7ef5fe574045dc0f141e1fbacbb020dd3035f7f3960660517784f00f56b`) |
| poyo | `mai-image-2.6-flash` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional 1–5 reference image URLs (JPEG, PNG, or WebP). Must be an array, even for one image. One image is edited; several images are combined. The output is about 1 megapixel and its size follows the reference images. Images larger than 1 megapixel are downscaled first. Each URL must be a publicly accessible HTTP or HTTPS URL. (`b2a2c7ef5fe574045dc0f141e1fbacbb020dd3035f7f3960660517784f00f56b`) |
| poyo | `mai-image-2.6-flash` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | GIF | Public URL | Offered unchecked | Optional 1-5 public reference image URLs (JPEG, PNG, WebP, or GIF). One image is edited, several are combined. The output is about 1 megapixel and follows the reference images; size and resolution are ignored. Images larger than 1 megapixel are downscaled first. (`2c45cd994a35c86c1011bd69c1ebd23b073af9f6fdef44d82c46237da9b39ae8`) |
| poyo | `mai-image-2.6-flash` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | GIF | Local file | Held — local format unqualified for this key | Optional 1-5 public reference image URLs (JPEG, PNG, WebP, or GIF). One image is edited, several are combined. The output is about 1 megapixel and follows the reference images; size and resolution are ignored. Images larger than 1 megapixel are downscaled first. (`2c45cd994a35c86c1011bd69c1ebd23b073af9f6fdef44d82c46237da9b39ae8`) |
| poyo | `mai-image-2.7` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Optional 1–5 reference image URLs (JPEG, PNG, or WebP). Must be an array, even for one image. One image is edited; several images are combined. Without size, the output follows the aspect ratio of the first reference image at about 1 megapixel. Reference images are used at up to about 1 megapixel. Each URL must be a publicly accessible HTTP or HTTPS URL. (`aeb23db712c2b241261fbb5c22fe3259f3669dab5af5ad661419aa2c803bb7cf`) |
| poyo | `mai-image-2.7` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional 1–5 reference image URLs (JPEG, PNG, or WebP). Must be an array, even for one image. One image is edited; several images are combined. Without size, the output follows the aspect ratio of the first reference image at about 1 megapixel. Reference images are used at up to about 1 megapixel. Each URL must be a publicly accessible HTTP or HTTPS URL. (`aeb23db712c2b241261fbb5c22fe3259f3669dab5af5ad661419aa2c803bb7cf`) |
| poyo | `mai-image-2.7-flash` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Optional 1–5 reference image URLs (JPEG, PNG, or WebP). Must be an array, even for one image. One image is edited; several images are combined. Without size, the output follows the aspect ratio of the first reference image at about 1 megapixel. Reference images are used at up to about 1 megapixel. Each URL must be a publicly accessible HTTP or HTTPS URL. (`aeb23db712c2b241261fbb5c22fe3259f3669dab5af5ad661419aa2c803bb7cf`) |
| poyo | `mai-image-2.7-flash` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional 1–5 reference image URLs (JPEG, PNG, or WebP). Must be an array, even for one image. One image is edited; several images are combined. Without size, the output follows the aspect ratio of the first reference image at about 1 megapixel. Reference images are used at up to about 1 megapixel. Each URL must be a publicly accessible HTTP or HTTPS URL. (`aeb23db712c2b241261fbb5c22fe3259f3669dab5af5ad661419aa2c803bb7cf`) |
| poyo | `minimax-h3-image` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Optional 1–16 reference image URLs. Passing this field selects image editing. Must be an array, even for one image. Images are numbered by their order in the array: the first URL is <Picture 1>, the second is <Picture 2>, and so on; use these tags in the prompt to refer to each image. Each URL must be a publicly accessible HTTP or HTTPS URL pointing to a JPEG, PNG, or WEBP image of up to 20 MB, with each side between 128 and 8192 pixels. (`4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f`) |
| poyo | `minimax-h3-image` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional 1–16 reference image URLs. Passing this field selects image editing. Must be an array, even for one image. Images are numbered by their order in the array: the first URL is <Picture 1>, the second is <Picture 2>, and so on; use these tags in the prompt to refer to each image. Each URL must be a publicly accessible HTTP or HTTPS URL pointing to a JPEG, PNG, or WEBP image of up to 20 MB, with each side between 128 and 8192 pixels. (`4ab98e193bcad111713bbdff46e8a7f75997bcf885d9a1f624626abde28f3d7f`) |
| poyo | `poyo-ai/image-translator` | `POST /api/generate/submit` | `image-translation` | `image_urls` | WebP | Public URL | Held — G5 · Q: target-language option | Exactly one image to translate. JPEG, PNG, GIF, WebP, or BMP, up to 50 MB. Must be a publicly accessible HTTP or HTTPS URL. (`ec93b6abe075900a126f64d2300ed92daa84613716d090e4b817cf36f06d9973`) |
| poyo | `poyo-ai/image-translator` | `POST /api/generate/submit` | `image-translation` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Exactly one image to translate. JPEG, PNG, GIF, WebP, or BMP, up to 50 MB. Must be a publicly accessible HTTP or HTTPS URL. (`ec93b6abe075900a126f64d2300ed92daa84613716d090e4b817cf36f06d9973`) |
| poyo | `poyo-ai/image-translator` | `POST /api/generate/submit` | `image-translation` | `image_urls` | GIF | Public URL | Held — G5 · Q: target-language option | Exactly one image to translate. JPEG, PNG, GIF, WebP, or BMP, up to 50 MB. Must be a publicly accessible HTTP or HTTPS URL. (`ec93b6abe075900a126f64d2300ed92daa84613716d090e4b817cf36f06d9973`) |
| poyo | `poyo-ai/image-translator` | `POST /api/generate/submit` | `image-translation` | `image_urls` | GIF | Local file | Held — local format unqualified for this key | Exactly one image to translate. JPEG, PNG, GIF, WebP, or BMP, up to 50 MB. Must be a publicly accessible HTTP or HTTPS URL. (`ec93b6abe075900a126f64d2300ed92daa84613716d090e4b817cf36f06d9973`) |
| poyo | `qwen-image-2.1` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Public URL | Held — no evidence of one output: question 9 | Omit or use an empty array for text-to-image. Otherwise provide 1-10 publicly accessible HTTP(S) reference URLs in prompt order. JPEG, PNG and WebP; up to 30MB and 25MP per image. Media limits are checked during generation. (`f7738d78f512e233222113b68c182a658d22fc621d4690f5072689871cb5a085`) |
| poyo | `qwen-image-2.1` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Omit or use an empty array for text-to-image. Otherwise provide 1-10 publicly accessible HTTP(S) reference URLs in prompt order. JPEG, PNG and WebP; up to 30MB and 25MP per image. Media limits are checked during generation. (`f7738d78f512e233222113b68c182a658d22fc621d4690f5072689871cb5a085`) |
| poyo | `qwen-image-2.1` | `POST /api/generate/submit` | `mask-image-edit` | `image_urls` | WebP | Public URL | Held — P3 · mask, markup and localized edits | Omit or use an empty array for text-to-image. Otherwise provide 1-10 publicly accessible HTTP(S) reference URLs in prompt order. JPEG, PNG and WebP; up to 30MB and 25MP per image. Media limits are checked during generation. (`f7738d78f512e233222113b68c182a658d22fc621d4690f5072689871cb5a085`) |
| poyo | `qwen-image-2.1` | `POST /api/generate/submit` | `mask-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Omit or use an empty array for text-to-image. Otherwise provide 1-10 publicly accessible HTTP(S) reference URLs in prompt order. JPEG, PNG and WebP; up to 30MB and 25MP per image. Media limits are checked during generation. (`f7738d78f512e233222113b68c182a658d22fc621d4690f5072689871cb5a085`) |
| poyo | `seedream-5.5` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Optional 1–10 reference image URLs. Passing this field selects image editing. Pass it as an array, including for a single image. Each URL must be a publicly accessible HTTP or HTTPS URL pointing to a JPEG, PNG, or WEBP image of up to 10 MB. (`5aed72c999e5a0e16e6755d6c0e1df2660c2ef363cd3fdd10913c96741edda44`) |
| poyo | `seedream-5.5` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional 1–10 reference image URLs. Passing this field selects image editing. Pass it as an array, including for a single image. Each URL must be a publicly accessible HTTP or HTTPS URL pointing to a JPEG, PNG, or WEBP image of up to 10 MB. (`5aed72c999e5a0e16e6755d6c0e1df2660c2ef363cd3fdd10913c96741edda44`) |
| poyo | `z-image` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Optional reference image array for editing. Must contain exactly 1 public image URL. Supported formats: JPEG, PNG, WEBP. Max size: 10MB. (`e4f756684a51a6bd6478f1f45af39ada39e7a06afe879edd3408d777b7ca4193`) |
| poyo | `z-image` | `POST /api/generate/submit` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional reference image array for editing. Must contain exactly 1 public image URL. Supported formats: JPEG, PNG, WEBP. Max size: 10MB. (`e4f756684a51a6bd6478f1f45af39ada39e7a06afe879edd3408d777b7ca4193`) |
| poyo | `flux-3-max/image-to-video` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | One starting image, optionally followed by an ending image. PNG, JPEG, and WebP are supported. Must be a publicly accessible HTTP or HTTPS URL. (`e94af9398353c4a3a85f4ba102bd8279736172d0a491c1efbb250ae4dd632515`) |
| poyo | `flux-3-max/image-to-video` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | One starting image, optionally followed by an ending image. PNG, JPEG, and WebP are supported. Must be a publicly accessible HTTP or HTTPS URL. (`e94af9398353c4a3a85f4ba102bd8279736172d0a491c1efbb250ae4dd632515`) |
| poyo | `flux-3-max/image-to-video` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | One starting image, optionally followed by an ending image. PNG, JPEG, and WebP are supported. Must be a publicly accessible HTTP or HTTPS URL. (`e94af9398353c4a3a85f4ba102bd8279736172d0a491c1efbb250ae4dd632515`) |
| poyo | `flux-3-max/image-to-video` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | One starting image, optionally followed by an ending image. PNG, JPEG, and WebP are supported. Must be a publicly accessible HTTP or HTTPS URL. (`e94af9398353c4a3a85f4ba102bd8279736172d0a491c1efbb250ae4dd632515`) |
| poyo | `kling-2.6-motion-control` | `POST /api/generate/submit` | `image-and-motion-video-to-video` | `image_urls` | WebP | Public URL | Held — P3 · source-video operations on Poyo.ai | Single character image URL (JPEG, PNG, WEBP, max 10MB). Must clearly show the subject's head, shoulders, and torso (`740b8176ac40070de8ec71080c7b6524a6203f25de92c9f92dda01131f4c53eb`) |
| poyo | `kling-2.6-motion-control` | `POST /api/generate/submit` | `image-and-motion-video-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Single character image URL (JPEG, PNG, WEBP, max 10MB). Must clearly show the subject's head, shoulders, and torso (`740b8176ac40070de8ec71080c7b6524a6203f25de92c9f92dda01131f4c53eb`) |
| poyo | `pixverse-v6-max` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | Exactly one public HTTP or HTTPS image URL for image-to-video. JPEG, PNG, or WebP. Do not send this field for text-to-video. (`93a175be59c6fd96db1725d7fe354beb394fe7e46423aef2c9396ba8c66496d1`) |
| poyo | `pixverse-v6-max` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Exactly one public HTTP or HTTPS image URL for image-to-video. JPEG, PNG, or WebP. Do not send this field for text-to-video. (`93a175be59c6fd96db1725d7fe354beb394fe7e46423aef2c9396ba8c66496d1`) |
| poyo | `seedance-1.5-pro` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | Reference image URLs for image-to-video generation (1st image as the first frame, 2nd image as the last frame). File URL after upload, not file content; Accepted types: image/jpeg, image/png, image/webp; Max size: 10.0MB (`35e396fc170a02b7264777f407fc26428e62e4fa8f0f872ba93da56651437218`) |
| poyo | `seedance-1.5-pro` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Reference image URLs for image-to-video generation (1st image as the first frame, 2nd image as the last frame). File URL after upload, not file content; Accepted types: image/jpeg, image/png, image/webp; Max size: 10.0MB (`35e396fc170a02b7264777f407fc26428e62e4fa8f0f872ba93da56651437218`) |
| poyo | `seedance-1.5-pro` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | Reference image URLs for image-to-video generation (1st image as the first frame, 2nd image as the last frame). File URL after upload, not file content; Accepted types: image/jpeg, image/png, image/webp; Max size: 10.0MB (`35e396fc170a02b7264777f407fc26428e62e4fa8f0f872ba93da56651437218`) |
| poyo | `seedance-1.5-pro` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Reference image URLs for image-to-video generation (1st image as the first frame, 2nd image as the last frame). File URL after upload, not file content; Accepted types: image/jpeg, image/png, image/webp; Max size: 10.0MB (`35e396fc170a02b7264777f407fc26428e62e4fa8f0f872ba93da56651437218`) |
| poyo | `seedance-2` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | GIF | Public URL | Offered unchecked | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | GIF | Local file | Held — local format unqualified for this key | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | GIF | Public URL | Offered unchecked | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | GIF | Local file | Held — local format unqualified for this key | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2` | `POST /api/generate/submit` | `reference-to-video` | `reference_image_urls` | WebP | Public URL | Held — Poyo.ai does not document this model's video frame size | Optional reference image URLs for multimodal reference-to-video mode. Supports up to 9 publicly accessible images. Supported image formats are JPG, JPEG, PNG, and WebP; each image should be up to 30 MB. You can reference images in the prompt by order, such as @Image1 or @Image2. Cannot be used together with image_urls. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2` | `POST /api/generate/submit` | `reference-to-video` | `reference_image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional reference image URLs for multimodal reference-to-video mode. Supports up to 9 publicly accessible images. Supported image formats are JPG, JPEG, PNG, and WebP; each image should be up to 30 MB. You can reference images in the prompt by order, such as @Image1 or @Image2. Cannot be used together with image_urls. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2-fast` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2-fast` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2-fast` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | GIF | Public URL | Offered unchecked | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2-fast` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | GIF | Local file | Held — local format unqualified for this key | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2-fast` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2-fast` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2-fast` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | GIF | Public URL | Offered unchecked | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2-fast` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | GIF | Local file | Held — local format unqualified for this key | Optional first and last frame images for image-to-video mode. Provide 1 or 2 publicly accessible image URLs. Index 0 is mapped to the starting frame and index 1 is mapped to the optional ending frame. Supported image formats are JPG, JPEG, PNG, WebP, GIF, and AVIF; each image should be up to 30 MB. Cannot be used together with any reference_*_urls fields. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2-fast` | `POST /api/generate/submit` | `reference-to-video` | `reference_image_urls` | WebP | Public URL | Offered unchecked | Optional reference image URLs for multimodal reference-to-video mode. Supports up to 9 publicly accessible images. Supported image formats are JPG, JPEG, PNG, and WebP; each image should be up to 30 MB. You can reference images in the prompt by order, such as @Image1 or @Image2. Cannot be used together with image_urls. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2-fast` | `POST /api/generate/submit` | `reference-to-video` | `reference_image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional reference image URLs for multimodal reference-to-video mode. Supports up to 9 publicly accessible images. Supported image formats are JPG, JPEG, PNG, and WebP; each image should be up to 30 MB. You can reference images in the prompt by order, such as @Image1 or @Image2. Cannot be used together with image_urls. (`ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0`) |
| poyo | `seedance-2.5-flash` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | First frame and optional last frame, in order. Publicly accessible HTTP or HTTPS JPEG, PNG, or WebP image URLs, each up to 30 MB. Use without reference_image_urls, reference_video_urls, and reference_audio_urls. (`d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86`) |
| poyo | `seedance-2.5-flash` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | First frame and optional last frame, in order. Publicly accessible HTTP or HTTPS JPEG, PNG, or WebP image URLs, each up to 30 MB. Use without reference_image_urls, reference_video_urls, and reference_audio_urls. (`d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86`) |
| poyo | `seedance-2.5-flash` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | First frame and optional last frame, in order. Publicly accessible HTTP or HTTPS JPEG, PNG, or WebP image URLs, each up to 30 MB. Use without reference_image_urls, reference_video_urls, and reference_audio_urls. (`d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86`) |
| poyo | `seedance-2.5-flash` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | First frame and optional last frame, in order. Publicly accessible HTTP or HTTPS JPEG, PNG, or WebP image URLs, each up to 30 MB. Use without reference_image_urls, reference_video_urls, and reference_audio_urls. (`d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86`) |
| poyo | `seedance-2.5-flash` | `POST /api/generate/submit` | `reference-to-video` | `reference_image_urls` | WebP | Public URL | Offered unchecked | Up to 10 reference images. Publicly accessible HTTP or HTTPS JPEG, PNG, or WebP image URLs, each up to 30 MB. (`d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86`) |
| poyo | `seedance-2.5-flash` | `POST /api/generate/submit` | `reference-to-video` | `reference_image_urls` | WebP | Local file | Held — local format unqualified for this key | Up to 10 reference images. Publicly accessible HTTP or HTTPS JPEG, PNG, or WebP image URLs, each up to 30 MB. (`d357039429b5bd9a6d57297e3a09d07d878300426ac0c9ae0fa19211d0723b86`) |
| poyo | `sync-lipsync-3` | `POST /api/generate/submit` | `image-and-driving-audio-to-avatar-video` | `image_urls` | WebP | Public URL | Held — P3 · audio and avatar inputs; schema uses oneOf, x-server-validation; required input uses audio_url x-audio-duration-seconds | Exactly one image (JPEG, PNG or WebP) containing the face to animate. Selects image mode; the output video matches the audio length. A public URL or a base64 data URI. (`ac6607c89d345175fb8f54d8979ee8347375108bd084654db42d2b43d364fc55`) |
| poyo | `sync-lipsync-3` | `POST /api/generate/submit` | `image-and-driving-audio-to-avatar-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Exactly one image (JPEG, PNG or WebP) containing the face to animate. Selects image mode; the output video matches the audio length. A public URL or a base64 data URI. (`ac6607c89d345175fb8f54d8979ee8347375108bd084654db42d2b43d364fc55`) |
| poyo | `veo3.1-fast` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Public URL | Held — Poyo.ai does not document this model's video frame size | Reference image URLs for image-to-video on supported models.  - Supports public http/https URLs.  - Maximum 3 images.  - Frame mode: first image is the start frame, second image is the end frame.  - Maximum file size: 10MB.  - Supported formats: .jpeg, .jpg, .png, .webp.  - `veo3.1-lite` does not support this parameter; do not pass `image_urls`. (`e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86`) |
| poyo | `veo3.1-fast` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Reference image URLs for image-to-video on supported models.  - Supports public http/https URLs.  - Maximum 3 images.  - Frame mode: first image is the start frame, second image is the end frame.  - Maximum file size: 10MB.  - Supported formats: .jpeg, .jpg, .png, .webp.  - `veo3.1-lite` does not support this parameter; do not pass `image_urls`. (`e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86`) |
| poyo | `veo3.1-fast` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | Reference image URLs for image-to-video on supported models.  - Supports public http/https URLs.  - Maximum 3 images.  - Frame mode: first image is the start frame, second image is the end frame.  - Maximum file size: 10MB.  - Supported formats: .jpeg, .jpg, .png, .webp.  - `veo3.1-lite` does not support this parameter; do not pass `image_urls`. (`e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86`) |
| poyo | `veo3.1-fast` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Reference image URLs for image-to-video on supported models.  - Supports public http/https URLs.  - Maximum 3 images.  - Frame mode: first image is the start frame, second image is the end frame.  - Maximum file size: 10MB.  - Supported formats: .jpeg, .jpg, .png, .webp.  - `veo3.1-lite` does not support this parameter; do not pass `image_urls`. (`e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86`) |
| poyo | `veo3.1-fast` | `POST /api/generate/submit` | `reference-to-video` | `image_urls` | WebP | Public URL | Held — Poyo.ai does not document this model's video frame size | Reference image URLs for image-to-video on supported models.  - Supports public http/https URLs.  - Maximum 3 images.  - Frame mode: first image is the start frame, second image is the end frame.  - Maximum file size: 10MB.  - Supported formats: .jpeg, .jpg, .png, .webp.  - `veo3.1-lite` does not support this parameter; do not pass `image_urls`. (`e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86`) |
| poyo | `veo3.1-fast` | `POST /api/generate/submit` | `reference-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Reference image URLs for image-to-video on supported models.  - Supports public http/https URLs.  - Maximum 3 images.  - Frame mode: first image is the start frame, second image is the end frame.  - Maximum file size: 10MB.  - Supported formats: .jpeg, .jpg, .png, .webp.  - `veo3.1-lite` does not support this parameter; do not pass `image_urls`. (`e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86`) |
| poyo | `veo3.1-quality` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Public URL | Held — Poyo.ai does not document this model's video frame size | Reference image URLs for image-to-video on supported models.  - Supports public http/https URLs.  - Maximum 3 images.  - Frame mode: first image is the start frame, second image is the end frame.  - Maximum file size: 10MB.  - Supported formats: .jpeg, .jpg, .png, .webp.  - `veo3.1-lite` does not support this parameter; do not pass `image_urls`. (`e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86`) |
| poyo | `veo3.1-quality` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Reference image URLs for image-to-video on supported models.  - Supports public http/https URLs.  - Maximum 3 images.  - Frame mode: first image is the start frame, second image is the end frame.  - Maximum file size: 10MB.  - Supported formats: .jpeg, .jpg, .png, .webp.  - `veo3.1-lite` does not support this parameter; do not pass `image_urls`. (`e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86`) |
| poyo | `veo3.1-quality` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Public URL | Offered unchecked | Reference image URLs for image-to-video on supported models.  - Supports public http/https URLs.  - Maximum 3 images.  - Frame mode: first image is the start frame, second image is the end frame.  - Maximum file size: 10MB.  - Supported formats: .jpeg, .jpg, .png, .webp.  - `veo3.1-lite` does not support this parameter; do not pass `image_urls`. (`e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86`) |
| poyo | `veo3.1-quality` | `POST /api/generate/submit` | `first-and-last-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Reference image URLs for image-to-video on supported models.  - Supports public http/https URLs.  - Maximum 3 images.  - Frame mode: first image is the start frame, second image is the end frame.  - Maximum file size: 10MB.  - Supported formats: .jpeg, .jpg, .png, .webp.  - `veo3.1-lite` does not support this parameter; do not pass `image_urls`. (`e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86`) |
| poyo | `wan2.6-image-to-video` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Public URL | Held — Poyo.ai does not document this model's video frame size | Reference image URLs for image-to-video (wan2.6-image-to-video only). Max 1 image; supported formats: .jpeg, .jpg, .png, .webp; max size 10MB (`41083bcfaca4aca4ee5f3bf539ba70708ffadecc236288458f26dead7166add8`) |
| poyo | `wan2.6-image-to-video` | `POST /api/generate/submit` | `first-frame-to-video` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Reference image URLs for image-to-video (wan2.6-image-to-video only). Max 1 image; supported formats: .jpeg, .jpg, .png, .webp; max size 10MB (`41083bcfaca4aca4ee5f3bf539ba70708ffadecc236288458f26dead7166add8`) |
| toapis | `flux-2-flex` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | - Supports JPEG, PNG, and WebP; up to 30 MB per image via ToAPIs upload and mirroring (`3df7deccb427d7328800b118d003119d8b4cae19f74180e1e8a50d4ef9aab9ec`) |
| toapis | `flux-2-flex` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | - Supports JPEG, PNG, and WebP; up to 30 MB per image via ToAPIs upload and mirroring (`3df7deccb427d7328800b118d003119d8b4cae19f74180e1e8a50d4ef9aab9ec`) |
| toapis | `flux-2-pro` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | - Supports JPEG, PNG, and WebP; up to 30 MB per image via ToAPIs upload and mirroring (`3df7deccb427d7328800b118d003119d8b4cae19f74180e1e8a50d4ef9aab9ec`) |
| toapis | `flux-2-pro` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | - Supports JPEG, PNG, and WebP; up to 30 MB per image via ToAPIs upload and mirroring (`3df7deccb427d7328800b118d003119d8b4cae19f74180e1e8a50d4ef9aab9ec`) |
| toapis | `gemini-nano-banana-2.1` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Maximum 20 MB per image. Supported formats: .jpeg, .jpg, .png, .webp, .heic, .heif. (`92f1317cd52498bf658c2698e1a8606a83946bd1f5afabd38cf5fe6a39869175`) |
| toapis | `gemini-nano-banana-2.1` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Maximum 20 MB per image. Supported formats: .jpeg, .jpg, .png, .webp, .heic, .heif. (`92f1317cd52498bf658c2698e1a8606a83946bd1f5afabd38cf5fe6a39869175`) |
| toapis | `gpt-image-2.5-flare` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Optional list of reference image URLs for image-to-image generation (up to 10 images). The images must be reachable by the server. Only image URLs are supported: local file uploads and base64 images are not accepted. Maximum 20 MB per reference image (platform limit; model official limit is 50 MB); supports PNG, JPEG, and WebP. For local images, obtain a URL first through the [Upload Image API](/docs/en/api-reference/uploads/images). (`26dd05d63beb2c638739442dc73131e467b98a7b8d70819578f0ae0db05dd51b`) |
| toapis | `gpt-image-2.5-flare` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional list of reference image URLs for image-to-image generation (up to 10 images). The images must be reachable by the server. Only image URLs are supported: local file uploads and base64 images are not accepted. Maximum 20 MB per reference image (platform limit; model official limit is 50 MB); supports PNG, JPEG, and WebP. For local images, obtain a URL first through the [Upload Image API](/docs/en/api-reference/uploads/images). (`26dd05d63beb2c638739442dc73131e467b98a7b8d70819578f0ae0db05dd51b`) |
| toapis | `gpt-image-2.5-sunburst` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Optional list of reference image URLs for image-to-image generation (up to 10 images). The images must be reachable by the server. Only image URLs are supported: local file uploads and base64 images are not accepted. Maximum 20 MB per reference image (platform limit; model official limit is 50 MB); supports PNG, JPEG, and WebP. For local images, obtain a URL first through the [Upload Image API](/docs/en/api-reference/uploads/images). (`26dd05d63beb2c638739442dc73131e467b98a7b8d70819578f0ae0db05dd51b`) |
| toapis | `gpt-image-2.5-sunburst` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Optional list of reference image URLs for image-to-image generation (up to 10 images). The images must be reachable by the server. Only image URLs are supported: local file uploads and base64 images are not accepted. Maximum 20 MB per reference image (platform limit; model official limit is 50 MB); supports PNG, JPEG, and WebP. For local images, obtain a URL first through the [Upload Image API](/docs/en/api-reference/uploads/images). (`26dd05d63beb2c638739442dc73131e467b98a7b8d70819578f0ae0db05dd51b`) |
| toapis | `gpt-image-2.5-flare-official` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | For image-to-image requests, add `image_urls` (or the `reference_images` alias) to the same JSON generation request. Up to **16 images**, publicly accessible URLs only (base64 and local file uploads are not supported), max 30 MB per reference image (platform limit; model official limit is 50 MB), supporting PNG, JPEG, and WebP. You can obtain URLs through the [image upload API](/docs/en/api-reference/uploads/images). Reference images incur image input token charges. Submission and polling use the same asynchronous flow. (`93add241f71685fa40c3d2d3979f3428be7f82f3346bd6e55dfdac04e502de8a`) |
| toapis | `gpt-image-2.5-flare-official` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | For image-to-image requests, add `image_urls` (or the `reference_images` alias) to the same JSON generation request. Up to **16 images**, publicly accessible URLs only (base64 and local file uploads are not supported), max 30 MB per reference image (platform limit; model official limit is 50 MB), supporting PNG, JPEG, and WebP. You can obtain URLs through the [image upload API](/docs/en/api-reference/uploads/images). Reference images incur image input token charges. Submission and polling use the same asynchronous flow. (`93add241f71685fa40c3d2d3979f3428be7f82f3346bd6e55dfdac04e502de8a`) |
| toapis | `gpt-image-2.5-sunburst-official` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | For image-to-image requests, add `image_urls` (or the `reference_images` alias) to the same JSON generation request. Up to **16 images**, publicly accessible URLs only (base64 and local file uploads are not supported), max 30 MB per reference image (platform limit; model official limit is 50 MB), supporting PNG, JPEG, and WebP. You can obtain URLs through the [image upload API](/docs/en/api-reference/uploads/images). Reference images incur image input token charges. Submission and polling use the same asynchronous flow. (`93add241f71685fa40c3d2d3979f3428be7f82f3346bd6e55dfdac04e502de8a`) |
| toapis | `gpt-image-2.5-sunburst-official` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | For image-to-image requests, add `image_urls` (or the `reference_images` alias) to the same JSON generation request. Up to **16 images**, publicly accessible URLs only (base64 and local file uploads are not supported), max 30 MB per reference image (platform limit; model official limit is 50 MB), supporting PNG, JPEG, and WebP. You can obtain URLs through the [image upload API](/docs/en/api-reference/uploads/images). Reference images incur image input token charges. Submission and polling use the same asynchronous flow. (`93add241f71685fa40c3d2d3979f3428be7f82f3346bd6e55dfdac04e502de8a`) |
| toapis | `gpt-image-2.6-flare` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Supports `jpeg`, `jpg`, `png`, and `webp`. Maximum `20 MB` per reference image (platform limit; official model limit is `50 MB`). (`34f7772dc349e59db1cd510125504507d94010849d19f8c0ba96d7caa32a5e0e`) |
| toapis | `gpt-image-2.6-flare` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Supports `jpeg`, `jpg`, `png`, and `webp`. Maximum `20 MB` per reference image (platform limit; official model limit is `50 MB`). (`34f7772dc349e59db1cd510125504507d94010849d19f8c0ba96d7caa32a5e0e`) |
| toapis | `gpt-image-2.6-flare-official` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | For image-to-image editing, add `image_urls` (the `reference_images` alias is also accepted) to the same JSON request, up to 16 images. URLs must be reachable by the server; local file uploads and base64 are not accepted. You can get URLs through the [image upload API](/docs/en/api-reference/uploads/images) first. Supports `png`, `jpeg`, and `webp`, up to `30 MB` per reference image (platform limit; official model limit is `50 MB`). Reference images are billed as image input tokens. (`ddd794f12ae489e66f6c70f2ed429625de63668274f8c41688b0c88e70598c02`) |
| toapis | `gpt-image-2.6-flare-official` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | For image-to-image editing, add `image_urls` (the `reference_images` alias is also accepted) to the same JSON request, up to 16 images. URLs must be reachable by the server; local file uploads and base64 are not accepted. You can get URLs through the [image upload API](/docs/en/api-reference/uploads/images) first. Supports `png`, `jpeg`, and `webp`, up to `30 MB` per reference image (platform limit; official model limit is `50 MB`). Reference images are billed as image input tokens. (`ddd794f12ae489e66f6c70f2ed429625de63668274f8c41688b0c88e70598c02`) |
| toapis | `gpt-image-2.6-sunburst` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Supports `jpeg`, `jpg`, `png`, and `webp`. Maximum `20 MB` per reference image (platform limit; official model limit is `50 MB`). (`34f7772dc349e59db1cd510125504507d94010849d19f8c0ba96d7caa32a5e0e`) |
| toapis | `gpt-image-2.6-sunburst` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Supports `jpeg`, `jpg`, `png`, and `webp`. Maximum `20 MB` per reference image (platform limit; official model limit is `50 MB`). (`34f7772dc349e59db1cd510125504507d94010849d19f8c0ba96d7caa32a5e0e`) |
| toapis | `gpt-image-2.6-sunburst-official` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | For image-to-image editing, add `image_urls` (the `reference_images` alias is also accepted) to the same JSON request, up to 16 images. URLs must be reachable by the server; local file uploads and base64 are not accepted. You can get URLs through the [image upload API](/docs/en/api-reference/uploads/images) first. Supports `png`, `jpeg`, and `webp`, up to `30 MB` per reference image (platform limit; official model limit is `50 MB`). Reference images are billed as image input tokens. (`ddd794f12ae489e66f6c70f2ed429625de63668274f8c41688b0c88e70598c02`) |
| toapis | `gpt-image-2.6-sunburst-official` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | For image-to-image editing, add `image_urls` (the `reference_images` alias is also accepted) to the same JSON request, up to 16 images. URLs must be reachable by the server; local file uploads and base64 are not accepted. You can get URLs through the [image upload API](/docs/en/api-reference/uploads/images) first. Supports `png`, `jpeg`, and `webp`, up to `30 MB` per reference image (platform limit; official model limit is `50 MB`). Reference images are billed as image input tokens. (`ddd794f12ae489e66f6c70f2ed429625de63668274f8c41688b0c88e70598c02`) |
| toapis | `minimax-h3-image` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | Official model requirements: JPG, JPEG, PNG, WebP, HEIC, or HEIF; 128-8192 px per side; up to 64 MiB per image. Platform limit: up to 30 MB per image when uploaded via ToAPIs or fetched from a URL. (`3c5ec2e24dd60a2d99e18f844b94baa505ad03c4576e7f10e3654bcbc3317a84`) |
| toapis | `minimax-h3-image` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | Official model requirements: JPG, JPEG, PNG, WebP, HEIC, or HEIF; 128-8192 px per side; up to 64 MiB per image. Platform limit: up to 30 MB per image when uploaded via ToAPIs or fetched from a URL. (`3c5ec2e24dd60a2d99e18f844b94baa505ad03c4576e7f10e3654bcbc3317a84`) |
| toapis | `qwen-image-3.0` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | - Official model image specs: JPG, JPEG, PNG, WebP, BMP, or TIFF (GIF/SVG unsupported); 384-3072 px per side; max 10 MB per image (`f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619`) |
| toapis | `qwen-image-3.0` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | - Official model image specs: JPG, JPEG, PNG, WebP, BMP, or TIFF (GIF/SVG unsupported); 384-3072 px per side; max 10 MB per image (`f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619`) |
| toapis | `qwen-image-3.0` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | GIF | Public URL | Provider unsupported | - Official model image specs: JPG, JPEG, PNG, WebP, BMP, or TIFF (GIF/SVG unsupported); 384-3072 px per side; max 10 MB per image (`f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619`) |
| toapis | `qwen-image-3.0` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | GIF | Local file | Provider unsupported | - Official model image specs: JPG, JPEG, PNG, WebP, BMP, or TIFF (GIF/SVG unsupported); 384-3072 px per side; max 10 MB per image (`f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619`) |
| toapis | `qwen-image-3.0-pro` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Public URL | Offered unchecked | - Official model image specs: JPG, JPEG, PNG, WebP, BMP, or TIFF (GIF/SVG unsupported); 384-3072 px per side; max 10 MB per image (`f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619`) |
| toapis | `qwen-image-3.0-pro` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | WebP | Local file | Held — local format unqualified for this key | - Official model image specs: JPG, JPEG, PNG, WebP, BMP, or TIFF (GIF/SVG unsupported); 384-3072 px per side; max 10 MB per image (`f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619`) |
| toapis | `qwen-image-3.0-pro` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | GIF | Public URL | Provider unsupported | - Official model image specs: JPG, JPEG, PNG, WebP, BMP, or TIFF (GIF/SVG unsupported); 384-3072 px per side; max 10 MB per image (`f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619`) |
| toapis | `qwen-image-3.0-pro` | `POST /v1/images/generations` | `reference-image-edit` | `image_urls` | GIF | Local file | Provider unsupported | - Official model image specs: JPG, JPEG, PNG, WebP, BMP, or TIFF (GIF/SVG unsupported); 384-3072 px per side; max 10 MB per image (`f60fb7ea3738e2787d486ea88fa242c5c6d8d38383070326f0387bf3f1a61619`) |
| toapis | `seedance-2-mini` | `POST /v1/videos/generations` | `first-frame-to-video` | `image_with_roles` | WebP | Public URL | Offered unchecked | Image URL (`jpg`/`jpeg`/`png`/`webp`, recommended `300`-`6000 px`, aspect ratio `0.4`-`2.5`, max `30 MB`). (`8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950`) |
| toapis | `seedance-2-mini` | `POST /v1/videos/generations` | `first-frame-to-video` | `image_with_roles` | WebP | Local file | Held — local format unqualified for this key | Image URL (`jpg`/`jpeg`/`png`/`webp`, recommended `300`-`6000 px`, aspect ratio `0.4`-`2.5`, max `30 MB`). (`8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950`) |
| toapis | `seedance-2-mini` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | `image_with_roles` | WebP | Public URL | Offered unchecked | Image URL (`jpg`/`jpeg`/`png`/`webp`, recommended `300`-`6000 px`, aspect ratio `0.4`-`2.5`, max `30 MB`). (`8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950`) |
| toapis | `seedance-2-mini` | `POST /v1/videos/generations` | `first-and-last-frame-to-video` | `image_with_roles` | WebP | Local file | Held — local format unqualified for this key | Image URL (`jpg`/`jpeg`/`png`/`webp`, recommended `300`-`6000 px`, aspect ratio `0.4`-`2.5`, max `30 MB`). (`8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950`) |
| toapis | `seedance-2-mini` | `POST /v1/videos/generations` | `image-reference-to-video` | `image_with_roles` | WebP | Public URL | Offered unchecked | Image URL (`jpg`/`jpeg`/`png`/`webp`, recommended `300`-`6000 px`, aspect ratio `0.4`-`2.5`, max `30 MB`). (`8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950`) |
| toapis | `seedance-2-mini` | `POST /v1/videos/generations` | `image-reference-to-video` | `image_with_roles` | WebP | Local file | Held — local format unqualified for this key | Image URL (`jpg`/`jpeg`/`png`/`webp`, recommended `300`-`6000 px`, aspect ratio `0.4`-`2.5`, max `30 MB`). (`8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950`) |
| toapis | `seedance-2-mini` | `POST /v1/videos/generations` | `multimodal-reference-to-video` | `image_with_roles` | WebP | Public URL | Offered unchecked | Image URL (`jpg`/`jpeg`/`png`/`webp`, recommended `300`-`6000 px`, aspect ratio `0.4`-`2.5`, max `30 MB`). (`8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950`) |
| toapis | `seedance-2-mini` | `POST /v1/videos/generations` | `multimodal-reference-to-video` | `image_with_roles` | WebP | Local file | Held — local format unqualified for this key | Image URL (`jpg`/`jpeg`/`png`/`webp`, recommended `300`-`6000 px`, aspect ratio `0.4`-`2.5`, max `30 MB`). (`8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950`) |
<!-- /catalog:coverage -->
