# Per-mode video Save limits

**Approved for implementation** by the council on 2026-11-25, with amendments. [Roadmap](SPEC.md) · [D6](decisions.md#d6--verify-downloaded-video-structure-in-typescript) · [First saved video](SPEC-first-saved-video.md)

Gallery saved no video over 12 s, whatever the mode. Each Queue-enabled video operation now has a **Save limit**: the longest output documented for its exact (provider, model, route, operation), quoted beside the value.

| Operation | Limit | Basis | Evidence (accessed 2026-11-24 unless stated) |
| --- | --- | --- | --- |
| ToAPIs `seedance-2-5` text-to-video, first-frame-to-video, first-and-last-frame-to-video | 30 s | provider | [generation](https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation): "The official range is `4`–`30`; use `-1` to let the model choose the duration." |
| ToAPIs `seedance-2-5` video-edit | 15 s | provider | (accessed 2026-12-06) [generation](https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation): "Editing accepts only `-1`, and the output length matches the input video" and `video_with_roles` allows 2–15 seconds per clip. The model guide and upstream [BytePlus Seedance 2.5](https://ai.byteplus.com/ark/region:ap-southeast-1/docs/seedance-2-5) state wider 30-second and 4–30-second edit bounds, which remain disclosed as a conflict. ([source-video edit](SPEC-seedance-video-edit.md)) |
| Poyo.ai `h3-max` text-to-video | 15 s | provider | [H3 Max](https://docs.poyo.ai/api-manual/video-series/h3-max.md): "`duration` is an integer from 5 through 15 seconds; the default is 5." |
| Poyo.ai `wan2.2-text-to-video-fast` text-to-video | 5 s | measured | (reviewed 2026-12-10) No duration field, and neither the schema nor the [docs page](https://docs.poyo.ai/api-manual/video-series/wan2.2-text-to-video-fast.md) (`6c3555a`, watched by `catalog:drift`) states a length. Its 2026-12-09 check, `providers/poyo/wan2.2-text-to-video-fast.check.json`, measured 5.031 s with D6 (161 frames at 32 fps, clip `ad10271`). `providers/poyo/measured-saves.ts` binds the record, the schema digest and the page. The row stays Review-only until it has one-output evidence. |

**Where it lives.** Every released video operation has `save: { seconds, basis } | null`, with basis `provider`, `upstream` or `measured`. The held [measured Flash edit proposal](SPEC-catalog-engine.md#g11d--seedance-25-flash-measured-local-source-edit) uses a 15 s `siluet` Save limit with the ordinary 1 s output allowance. The measured 4–15 s source profile has its own strict bounds. Seedance registry entries carry it, and `poyoVideoEntry` copies it from `PoyoVideoDescriptor.save`. From G7 each derived Poyo.ai text-to-video row fills it from data: `save` in the server's rows (`providers/poyo/video-queue.json`; the browser's `poyo-video-queue.json` omits it) is the documented `duration` maximum (8–30 s on the 25 rows), with basis `provider` and the schema's words where it has them, and a row without a documented maximum stays Review-only unless it has no duration field, its documentation states no output length, and a review set its limit from a recorded check of that exact operation, with basis `measured` ([owner decisions, 2026-12-10](decisions.md#owner-decisions-2026-12-10)). Review builds the Save disclosure from the operation in one place and binds the number into the terms digest that Queue claims. Queue stores it as `image_job.save_seconds`, and Save reads the job. Claimed jobs keep what they reviewed (as in D10), so a later catalog revision cannot change a queued job's limit.

**Rule.** Save accepts a presented duration > 0 and ≤ the job's limit + 1 s. The 1 s is Gallery's local allowance for container rounding, not a provider guarantee. Observed overruns: H3 Max 5 s presented 5.1667 s; Seedance 4 s presented 4.064 s. The limit belongs to the mode, not the request. A clip longer than requested but within the allowance is the provider's billable output and saves. `-1` (auto) and source-following edits follow the same rule. Sample tables are bounded for limit + 1 s at 60 video frames per second, and at 48 kHz AAC in the 960- or 1,024-sample frames `esds` declares, plus 17 priming frames.

**Source-following operations.** The provider may say the output follows a source. When the exact route bounds the submitted source field, that narrower provider limit sets the output Save limit. A wider upstream cap remains disclosed and does not override the route evidence. For an unmeasured public URL, Review warns that a source outside the provider limit may still be charged and held. If no finite route or upstream bound can safely bound the output at 60 s or less, the mode is Review-only. Siluet never fetches a source URL.

**Review-only.** A mode without a finite route, upstream or measured bound at 60 s or less has `save: null`. Review shows only the blocker "Queue is unavailable because Gallery cannot bound this mode's output length." with no "up to N" sentence, and Queue makes zero POSTs.

**Ceiling.** Gallery stores durations up to 61 s (60 s + the allowance). That covers every bounded mode either provider documents except two long-form tools whose length follows their input (300 s of driving audio; a 360 s source for the translator, whose total output is inferred and whose segment lengths are unknown), which stay Review-only. The 64 MiB, 4 MiB `moov` and 2,073,600 px bounds also apply to [G14a](SPEC-catalog-engine.md#g14a--h3-max-widescreen-text-video), which allows exactly 2,200 × 942 for the signed H3 Max text pair. The ordinary edge bound is 1,920 px. The real 480p clips run at about 3–4 Mbit/s, so 30 s is about 15 MB.

**Review** shows: "Gallery saves complete H.264/AAC MP4 files up to N seconds, the provider's documented maximum for this mode, plus 1 second for container rounding, within its size and dimension limits. A completed billable clip outside them stays with the provider." For basis `upstream`, the clause reads "the upstream model's documented maximum for this mode, unverified on this route". For basis `measured`, it reads "a limit set from the length Siluet measured on a recorded check of this mode, which its documentation does not state". The measured length must be at most that limit plus the 1 s allowance.

**Storage and replay.** Fresh installations enforce a positive integer `image_job.save_seconds` on video jobs and a 61 s ceiling on Gallery videos. A job with no stored limit keeps the conservative 12 s bound, 720 video samples and 580 audio samples. When the reviewed limit changes, an unclaimed Review goes stale. Replaying a claimed Review returns its existing job without another submission.

**Out of scope:** the offered ranges stay as they are (Seedance 4–10 s; H3 Max offers Poyo.ai's documented 5–15 s since G7); widening Seedance is a separate owner decision. Also out: `-1` requests, new operations, byte-cap changes and a Jobs message that names the limit.

**Acceptance:**

- For each shipped mode, a clip at limit + 1 s saves and one tick over is held.
- Sample bounds follow the limit and the declared AAC frame length.
- A mode without a limit is Review-only with zero POSTs.
- Saved Gallery rows and claimed jobs reopen on current storage with their recorded limits.
- Review states each limit.
- The recorded H3 Max and Seedance structures still verify.
