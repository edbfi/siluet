# Foundation tasks

- [x] Install the workflow skills and record the approved direction. Verify the generated lock and project-specific install targets.
- [x] Start a clean build on Bun. Verify the page and health endpoint on a loopback address.
- [x] Run the checks in the README, including the smoke test against the built server.
- [x] Land the general Bun web workflows. Both `ci-ok` and `pr-policy` passed on [PR #1](https://github.com/edbfi/siluet/pull/1), and [CI passed on the merged commit](https://github.com/edbfi/siluet/actions/runs/44905613387).
- [x] Verify the [main ruleset](https://github.com/edbfi/siluet/rules/27793694) requires both checks from GitHub Actions. Read back the repository's merge, sign-off and Actions settings.
- [x] Add the upstream Dependabot auto-merge workflow and the full Biome migration workflow together after verifying the gate.
- [x] Verify Dependabot security updates are enabled in the [repository settings](https://github.com/edbfi/siluet/settings/security_analysis). Checked 2026-11-22.
- [ ] Confirm the central Bun maintenance token can open a maintenance PR for Siluet. Still to check: the `edbfi-bun-maintenance` token covers `edbfi/siluet` with read-write Contents and Pull requests and has not expired. On 2026-12-09 the owner reported the token is already provided; its scope and expiry were not read back. Close this item when the first real Bun maintenance PR opens. The [scheduled run](https://github.com/edbfi/edbfi-ci/actions/runs/44910073092) found Bun 1.4.5 clean on 2026-11-21, so it exercised discovery only. The [upstream setup](https://github.com/edbfi/edbfi-ci/blob/main/SETUP.md#credentials) lists the account-level grant.

## Batch R

- [x] Verify fresh storage, old-directory refusal in both entry points, schema constraints, Queue replay and the built app before merge. Batch R checks are recorded for the release candidate.

## v0.1.0, the complete feature set

Order and gates: [plan](plan.md), [D11](../docs/decisions.md#d11--v010-waits-for-full-d2-coverage). The owner moved the release to full D2 coverage on 2026-11-26.

- [ ] [Gallery originals](../docs/SPEC-gallery-originals.md) · Verify thumbnail-only browsing, offline export and ranged playback, independent capture and recovery, then reassess coverage against the qualified paths.
- [x] The #71 follow-ups are merged: the Download link's pending state and read-slot wait, `send()` across an early remount and with a `Request` body, key rotation on sign-in, and Gallery's can't-play note in WebKit. In Firefox, the forty-tab restore journey passes, and so does the Image Studio mobile-menu journey under parallel load.
- [x] Council approved the [catalog engine](../docs/SPEC-catalog-engine.md). The engine and its [coverage report](../docs/catalog-engine-inventory.md) are in use. The full D2 coverage gate below remains open.
- [ ] Each Phase 3 module has a council-confirmed spec and merges with verified Save in the built app:
  - [x] [Uploads 2](../docs/SPEC-uploads-2.md) has WAV preparation and a recording-provider path ([#206](https://github.com/edbfi/siluet/pull/206)) and the video-only H.264 remux library ([#212](https://github.com/edbfi/siluet/pull/212)).
  - [x] Shared copies ([#271](https://github.com/edbfi/siluet/pull/271)), streamed staging (S2, [#274](https://github.com/edbfi/siluet/pull/274)) and [D8 Linux measurements](../docs/decisions.md#d8--linux-and-macos-only) ([#290](https://github.com/edbfi/siluet/pull/290)) support local WAV with Review when ready (W1, [#299](https://github.com/edbfi/siluet/pull/299)). Verified local MP4 edits on Standard (M1b, [#325](https://github.com/edbfi/siluet/pull/325)) with optional AAC-LC (M2, [#332](https://github.com/edbfi/siluet/pull/332)), ordered Mini references (M3, [#342](https://github.com/edbfi/siluet/pull/342)) and measured silent Flash edits ([#346](https://github.com/edbfi/siluet/pull/346)).
  - [x] [Upload activity](../docs/SPEC-upload-activity.md) tracks both upload legs, shows the activity strip and retries only uploads. Council approved the [batch revision](../docs/SPEC-upload-activity.md#9-acceptance-and-slices).
  - [x] Verified durable waiting, cancellation and recovery, Jobs attempt labels, batch membership and numbered copies, grouped views and Queue when ready. Each new job needs fresh Review and consent.
  - [x] [Stored prompts](../docs/SPEC-stored-prompts.md) default on. Privacy offers confirmed deletion, Jobs shows saved prompts, and Run again restores eligible drafts for fresh Review ([#210](https://github.com/edbfi/siluet/pull/210), [#218](https://github.com/edbfi/siluet/pull/218), [#226](https://github.com/edbfi/siluet/pull/226)).
  - [x] [Settings in categories](../docs/SPEC-settings.md) (M1): Providers with a tab per provider and ToAPIs › Models, Privacy, Security, Appearance and Diagnostics, each its own route, with redirects from the old addresses. Privacy includes Save prompts.
  - [x] One output by default: every count control starts at 1, or at the smallest count a model's docs allow, with a number field and up and down buttons. The Kling series keeps 2, its documented minimum. Done in [#187](https://github.com/edbfi/siluet/pull/187): the audit found every other control already at 1 (Seedream sequential sets at 2), and ToAPIs Kling Image 4.0 text and edit now offer Images 1–9 from 1 (tag-blocking 560 → 558).
  - [ ] Evidence grouped by shared fact: a paid-check plan under [docs first](../docs/decisions.md#docs-first) groups the blocking items, free sources go first, and each rule change that lets one model's evidence stand for others goes through council before a paid call relies on it.
  - [x] [Diagnostics](../docs/SPEC-diagnostics.md) records app and upload events, shows the log and prepares support reports.
  - [x] Verified event correlation and redaction for waits, cancellations, replacements and shared copies. [Never-sent cancellations](../tests/browser/file-edit.spec.ts) stay in the log and out of support reports. [Shared reports](../tests/browser/queued-drafts.spec.ts) follow the assigned copy across restart.
  - [x] [Multi-output](../docs/SPEC-multi-output-image-sets.md) T2 and T3: ToAPIs "more than one output" ([#178](https://github.com/edbfi/siluet/pull/178)), then ToAPIs Seedream sequential sets ([#181](https://github.com/edbfi/siluet/pull/181)).
  - [x] [M6 local image inputs](../docs/SPEC-provider-media-cleanup.md#m6-local-webp-and-gif): ToAPIs still WebP on Qwen 3.0 and single-frame GIF on Poyo.ai Bria are qualified. The owner deferred local single-frame GIF for ToAPIs image models from the v0.1.0 gate ([D11 decision](../docs/decisions.md#toapis-image-gif-in-v010)).
  - [x] [Layer decomposition](../docs/SPEC-layer-decomposition.md) and [video extension](../docs/SPEC-video-extension.md) have approved specs. Positioned layers save offline ([#242](https://github.com/edbfi/siluet/pull/242)). Studio explains held extensions ([#233](https://github.com/edbfi/siluet/pull/233)).
  - [ ] Qualify production Queue and Save for layers, extension, remaining Happy Horse operations and the other documented operations.
- [ ] Each council follow-up of 2026-12-09 merges or is declined with a reason. Settled: the `echoSpans` worst case and a Sol re-review of #171's last two redaction fixes ([#179](https://github.com/edbfi/siluet/pull/179)); the Kling series default count (owner, above); the staging route's timeout, declined because on Bun 1.4.5 the 10 s idle default did not cut off work after the body was read ([#176](https://github.com/edbfi/siluet/pull/176)); and the pre-release directory refusal, which stays because it keeps a development installation's data as a backup rather than opening it with the release schema (D3). The redactor size follow-up is settled by splitting [event redaction](../src/lib/server/services/diagnostics/redaction.ts) from [text matching and provider-value checks](../src/lib/server/services/diagnostics/text-redaction.ts). On the tag candidate, verify at least 2 KiB of client bundle headroom under 708 KiB with Ark UI and run the D9 budget on a scratch volume with enough space. The [owner's December 13 decision](../docs/decisions.md#toapis-api-origin) supersedes the December 9 deferral of the ToAPIs host move. The December 9 decision still defers 24-bit or 60 fps inputs on ToAPIs ([Uploads 2](../docs/SPEC-uploads-2.md) question 2) and multi-output S8's optional paid probes (listed gap 3) beyond v0.1.0.
- [ ] `catalog:coverage` reports a tag-blocking count of zero: no Blocking operation, untested class, local-file kind, incomplete composer, Gallery capability or guard item remains, unless the owner approves a scope change; a D4 exception does not stop a row from counting.
- [ ] Before enabling [HappyWan pairs](../docs/SPEC-happywan-last-frame.md), keep a verified replacement pending when a temporary key read failure leaves the damaged original intact. The offline verifier currently rejects the verified copy on `EMFILE`.
- [ ] At each family's documented maximum image and video output, Gallery saves, reopens and downloads.
- [ ] Each operation of HappyWan (`happywan`, `happywan-prime`) on both providers, Poyo.ai `magi-2` and `nano-banana-3`, and ToAPIs `gemini-nano-banana-3` and `gemini-nano-banana-3-official` queues, is a listed gap or is provider unsupported. Both providers' HappyWan docs were read on 2026-12-08, after the prior pins: Poyo.ai [`video-series/happywan.md`](https://docs.poyo.ai/api-manual/video-series/happywan.md) (`d54264e7…`, OpenAPI `happywan.json` `3280ecc5…`) and ToAPIs [`videos/happywan/generation`](https://docs.toapis.com/docs/en/api-reference/videos/happywan/generation.md) (`b7dbc08c…`). Both document text-to-video, first/last frames, up to 70 references and 2–45 s at 480p–1080p, plus edit and extend. Poyo.ai's re-pin to `31c3c39` (2026-12-09) added both, with MAGI-2 and Nano Banana 3, each Review-only on its first missing fact ([inventory](../docs/catalog-engine-inventory.md#re-pin-to-31c3c39)). The [owner admitted the four ToAPIs IDs](../docs/decisions.md#owner-decisions-2026-12-09) on 2026-12-09. Nano Banana 3 Standard queues text and ordinary edits. Official stays in Review until text has evidence for the new host and edits have an output count Gallery can save. HappyWan text, public frames and image references queue on both providers ([inventory](../docs/catalog-engine-inventory.md#happywan-generation)). Standalone last frame, edits and extensions stay held.
- [x] All four Poyo.ai Flux 3.1 operations queue after D4 acknowledgement. Both text modes, one starting frame and 1–8 public image references share [11 fixed sizes](../docs/catalog-engine-inventory.md#flux-31-video-2026-12-13). Only the two text modes offer Auto at 720p. Auto at 1080p and five oversized 1080p combinations stay held.
- [x] Before multi-output slice S9, `budget.test.ts` runs the [D9 combined scenario](../docs/SPEC-multi-output-image-sets.md): two maximum-size sets, three more in backoff and one finalizing on expiry, against the memory and 6,340 MiB disk budget. S3 measures two concurrent three-member 8K sets only. Run at full size with S9 (`measure-save.ts backoff`): on Linux x64, the expiring set published while both ten-member series held nine members each; 5,654 MiB staged at peak and 1,221 MiB resident, within the `saves67` ceiling, in 29 s (6,168 MiB with both series whole beside 1,028 MiB retained, before the overlap was forced). No CI runner figures are recorded for it yet.
- [ ] Each new video family's Save is verified from fixtures when its output fits the D6 profile; a structure outside it was qualified by a suitable real sample, and any new sample came from an owner-approved live call.
- [ ] Code the 2026-12-09 evidence amendments with the first row each one admits: a ToAPIs container note that carries to the same ID's frame and image-reference keys ([rule 4](../docs/decisions.md#toapis-text-to-video-admission)) and a `FrameBound` that accepts a `MeasuredSource` for a single-cell Poyo.ai text key ([measured frame](../docs/decisions.md#docs-first)). Rule 5 (`video` accepted on submit for hedged pages, on Vidu Q3 and Kling v3 Omni) and rule 6 (the legacy Kling submit rule with fixtures built from each recorded acknowledgement) are coded with the batch 2 admissions ([spec](../docs/SPEC-catalog-engine.md), *G11a batch 2 admissions*).
- [ ] Settle what the rule 3 text admissions left open ([spec](../docs/SPEC-catalog-engine.md), *G11a rule 3 admissions*). Hailuo 02 and 2.3 offer their documented text tiers except for 02’s refused 512P at 6 s. Revisit that pair if ToAPIs clarifies the refusal. Gemini Omni Flash’s omitted duration is [listed gap 3](../docs/catalog-engine-inventory.md#values-left-out-without-a-documented-bound). Name it in the release notes and revisit it if ToAPIs documents a bound. The first real request to HappyHorse or Gemini Omni with `disable_nsfw: false` confirms or refutes the open-absent reading. From batch 2 (*G11a batch 2 admissions*): the first real request to any of the six rows with `disable_nsfw: false` confirms or refutes the open-absent reading.
- [x] Code [rule 7](../docs/decisions.md#toapis-text-to-video-admission) with the rows it admits. Each record keeps `outcome: "other"`; its container note records the adoption and D6's result on the kept clip, and the validator accepts it only while it passes rule 3 plus rule 7. `kling-4.0` and `kling-4.0-flash` queue text-to-video and accept `video` or `generation.task`. At this admission, `wan2.6` stayed Review-only on frames: its 720p check returned 1,920 × 1,080 ([spec](../docs/SPEC-catalog-engine.md), *G11a rule 7 admissions*).
- [x] Re-bundled the Poyo.ai feed and basis byte for byte from `pricing-data` at `f982e35` ([December 11 pricing run](https://github.com/edbfi/siluet/actions/runs/48844734658)). The published feed preserves all 139 rates, including the text rates for Veo 3.1 Fast Official, Quality Official, Lite Official and Omni Flash. The retired non-Official Fast and Quality IDs are separate.
- [ ] Optional owner choice for Veo 3.1 Lite Official: G16 currently starts it at 720p and 4 s. Switching the default to 1080p requires 8 s ([spec](../docs/SPEC-catalog-engine.md), *WebM examples*).
- [x] `wan2.2-text-to-video-fast` queues on the [model page’s one-output evidence](https://poyo.ai/models/wan-2-2-fast/llms.txt) with its [measured 5 s Save limit](../docs/SPEC-video-save-limits.md).
- [ ] Settle what the rule 7 admissions left open. `wan2.6` text-to-video queues the ten explicit `WIDTH*HEIGHT` sizes that [ToAPIs specifies as output pixels](https://docs.toapis.com/docs/en/api-reference/videos/wan2.6/generation) (74–90, `a8a3e90`), with `resolution` and `aspect_ratio` omitted. They fit D6 with a 15 s Save limit. Tier-and-ratio selections stay held pending production frame evidence. The earlier 720p × 16:9 check returned 1,920 × 1,080 and omitted the D4 field. It binds MP4 and the submit reply under rule 7. ToAPIs' acceptance of `disable_nsfw: false` with explicit size remains unconfirmed. The first real request to Kling 4.0 or 4.0 Flash with `disable_nsfw: false` confirms or refutes the open-absent reading. `kling-video-o1`'s rule 3 check (`std`, 3 s) was refused on 2026-12-10 with HTTP 400 and no task ID, and a lookup by its business ID found no task, so its 36-credit charge stays provisional; a second attempt, such as the 5 s its page calls typical, needs the owner's express approval.
- [ ] Short release notes name each listed gap, the provider-unsupported pairs and the families with real-clip evidence, include the [ToAPIs local GIF note](../docs/decisions.md#toapis-image-gif-in-v010) and say Safari is untested beyond Playwright WebKit.
- [ ] A security review of the release candidate is recorded in D11, with every blocker resolved or accepted.
- [ ] On the commit to tag: the local checks, both [D11 release clips](../docs/decisions.md#release-clips) checked by SHA-256 and through `verifyVideoFile`, the pricing check below, and the [D8 Release workflow](../docs/decisions.md#d8--linux-and-macos-only) on Linux x64, Linux arm64 and hosted Apple Silicon pass, and the README is current. Then the owner tags `0.1.0` and titles the release `v0.1.0`.
- [x] Within two days of G7b's merge, dispatch `pricing.yml`: it publishes the derived table rates as an update, and `pricing:refresh` reports "updated". While upstream stays at `053ca47`, `h3-max` keeps `{480p, 768p}`; at a later revision its 1080p publishes. Then re-bundle `pricing-data`'s feed and basis and `pricing-data-toapis`'s feed byte for byte, as #92 did. Each queued derived operation without a rate keeps its named disposition in `scripts/pricing/providers/poyo/unpriced.ts` (G7c, permanent or question 7). Re-bundled on 2026-11-30 from `pricing-data` `bb5f7ed` (49 rates, 46 digests) and `pricing-data-toapis` `42d5c0d`; both are conflict-free updates of the prior bundle, 46 derived rows quote, the other 41 keep their dispositions, and `h3-max` stays `{480p, 768p}`. After G7c, re-bundled on 2026-11-30 from `pricing-data` `8599cfe` (78 rates, 75 digests) and the unchanged `pricing-data-toapis` `42d5c0d`, again conflict-free at `053ca47`: 75 of the 87 queued operations quote, 5 of them as a maximum, and the other 12 keep their dispositions in `unpriced.ts`.
- [ ] On the commit to tag, after `git fetch origin pricing-data pricing-data-toapis`, the four-feed check passes, and the feeds price every shipped priced operation; it fails at 14 days or fewer. At this snapshot the bundled ToAPIs feed reaches the 14-day threshold on December 31 at 03:44 UTC and Poyo.ai on December 28 at 18:45 UTC. Refresh and re-bundle before the tag if either provider reaches the threshold.
  ```sh
  git show origin/pricing-data:pricing/v1/poyo.json > /tmp/poyo.json
  git show origin/pricing-data:pricing/v1/poyo-basis.json > /tmp/poyo-basis.json
  git show origin/pricing-data-toapis:pricing/v1/toapis.json > /tmp/toapis.json
  bun scripts/pricing/freshness.ts --fail-within-days 14 --require-nano-banana-3 --poyo /tmp/poyo.json \
    --poyo-basis /tmp/poyo-basis.json --toapis /tmp/toapis.json \
    --bundled-poyo pricing/v1/poyo.json --bundled-poyo-basis pricing/v1/poyo-basis.json \
    --bundled-toapis pricing/v1/toapis.json
  ```
- [x] After #113, the [pricing run](https://github.com/edbfi/siluet/actions/runs/47437660357) republished the emptied branches. Bundled the Poyo.ai feed and basis from `pricing-data` at `0d137344` and the ToAPIs feed from `pricing-data-toapis` at `bd472ca0` byte for byte. The four-feed freshness check passed.

## After v0.1.0

- [ ] Once v0.1.0 is published, clean up any remaining skill artifacts the repository no longer needs, with the scope confirmed by the owner ([decision](../docs/decisions.md#owner-decisions-2026-12-09)).

## v0.1.0 scoped preview (superseded 2026-11-26)

Preparation for the earlier scoped preview.

- [x] The bundled Poyo.ai feed is refreshed first. It includes `h3-max` (on `pricing-data` since `db0551e`, 2026-11-23) and matches `pricing-data` semantically ([#63](https://github.com/edbfi/siluet/pull/63)). On 2026-11-25 the rates equal `pricing-data` `b08488a`; only `confirmedAt` differs.
- [x] The ToAPIs collector publishes a feed with the Seedream reference-image rate, still fails closed on any other change, and is bundled. Review adds $0.0064 per reference image to ToAPIs edits. `freshness.ts --toapis` and `--bundled-toapis` exist, and both freshness jobs (`pricing.yml` `check-freshness`, `ci.yml` `pricing-freshness`) check the published feed, with `check-freshness` also checking the bundled one. [#66](https://github.com/edbfi/siluet/pull/66); a [pricing run](https://github.com/edbfi/siluet/actions/runs/45527357589) published it, and the [dispatched CI run](https://github.com/edbfi/siluet/actions/runs/45527441871) passed `pricing-freshness`.
- [x] Superseded by the pricing check above; passed on 2026-11-25.
- [x] Documentation sync, done by [#64](https://github.com/edbfi/siluet/pull/64): capability map through #61, D11, D12, the promoted decisions and the plan.
- [x] Generate one real clip per shipped video family with owner approval (2026-11-24): Poyo.ai H3 Max 5 s 480p for 50 credits, ToAPIs Seedance 2.5 4 s 480p for 77.66 credits. Both fail `verifyVideoFile` on `5321d7f`. The originals were archived outside Git in `audit/realclip/`, SHA-256 `0942ac5a…be96d` (H3 Max) and `bad803dc…76363` (Seedance).
- [x] The council confirms the D6 revision for these structures: an approved plan and three code rounds ending in unanimous approval, then [#65](https://github.com/edbfi/siluet/pull/65) ([CI on the merged commit](https://github.com/edbfi/siluet/actions/runs/45525368090)).
- [x] Preparation evidence: both untouched originals pass `verifyVideoFile` from `src/`, with its output and their SHA-256 recorded, and the saved bytes stay the provider's. On `6b94cd7` (2026-11-25), under each mode's limit and under the legacy limit: H3 Max `0942ac5a…be96d` 832×480, 5.1667 s, 124 video and 162 audio samples; Seedance `bad803dc…76363` 854×480, 4.064 s, 97 and 128. Auto-save verifies the downloaded scratch file and renames it into Gallery unchanged.
- [x] CI fixtures built from the recorded structures pass, while another `uuid` box, a bad JUMBF or `jumd`, a C2PA box over 1 MiB and, under the AAC priming exception, over-priming, non-1,024-sample AAC frames and an edit past the first sample are refused.
- [x] Completed, unsaved clips held for an MP4 refusal the fix now accepts re-arm once: those with unexpired links save with one status read and no generation call; expired ones settle as expired with zero status reads.
- [x] The council confirms the per-mode video Save limits spec, the implementation merges, and Review states each mode's limits ([#67](https://github.com/edbfi/siluet/pull/67), [SPEC](../docs/SPEC-video-save-limits.md)).
- [x] [#62](https://github.com/edbfi/siluet/pull/62) is rebased onto the per-mode limits with its source-length disclosure at 30 s, passes its checks and merges (`49b1451`, [CI on the merged commit](https://github.com/edbfi/siluet/actions/runs/45542430661)).
- [x] A cross-cutting security review is recorded as one short entry in `docs/decisions.md` with its scope, date, findings and their dispositions, and every blocker is resolved or explicitly accepted by the owner. Recorded on 2026-11-25 with its fixes ([#69](https://github.com/edbfi/siluet/pull/69)); the cross-port session cookie is fixed with browser-key sessions ([#71](https://github.com/edbfi/siluet/pull/71)), with an agent-browser check, run in Chrome, standing in for real Safari.
- [x] Re-check the README against shipped behaviour after the per-mode limits and #62. Checked against `6b94cd7`, edited in [#70](https://github.com/edbfi/siluet/pull/70). The cookie item is now a fix (owner decision 2026-11-25), not a README note. Former note: waits on the owner's decision.
- [x] The release coverage table lists each operation as verified, Review-only or pending and cites the real-clip results, and `package.json` reads `0.1.0`. `main` reads `0.1.0` since [#70](https://github.com/edbfi/siluet/pull/70); the table is superseded by the short notes D11 now asks for.
- [x] Checked on `23efde9` (2026-11-25): hosted `ci-ok`, both archived clips through `verifyVideoFile`, the four-feed 14-day pricing check, and locally `check`, `lint`, `test`, `build`, media cleanup and prek pass. Local smoke had three Firefox failures under host load; two passed alone, and the Image Studio mobile-menu journey failed 2 of 3 with three workers and passed 6 of 6 with one (a follow-up above). The owner accepted an agent-browser check, run in Chrome, in place of real Safari (2026-11-26). Superseded by the section above.

## R0 operations

- [ ] Each R0 PR passes the local checks, `ci-ok` and `pr-policy`. The pricing PRs also pass their pricing run and the failing tests listed in each PR body.
- [x] The [same-day pricing rerun](https://github.com/edbfi/siluet/actions/runs/45527436998) printed “ToAPIs pricing was already published today.”
- [x] [Check pricing freshness](https://github.com/edbfi/siluet/actions/runs/47437660357) passed. On 2026-12-05, `pricing:refresh` from #113 with an empty cache reported “updated” for both providers, including the Poyo.ai source and confirmation dates.
- [x] The [dispatched CI run](https://github.com/edbfi/siluet/actions/runs/45527441871) passed `pricing-freshness`.
- [x] Verify the last editors of the `pricing.yml` and `ci.yml` cron lines receive scheduled-failure email. The owner confirmed on 2026-12-09 that scheduled failures email them.
- ~~Refresh the bundled feed.~~ Superseded by the v0.1.0 bundle refresh.
- [x] The scheduled [immortality run](https://github.com/edbfi/siluet/actions/runs/46712240384) succeeded on 2026-12-01.

## Poyo.ai video family (R3)

- [x] Parse H3 Max from its descriptor and refuse out-of-range inputs, foreign keys and ToAPIs routing.
- [x] Classify Poyo video acknowledgements, refusals, uncertainty, throttling and status with fresh fixtures.
- [x] Split video jobs from ToAPIs correlation at every `business_id` site and poll H3 for ten minutes from its acknowledgement.
- [x] Queue, replay and track one H3 job with no second POST across restart, key changes and a late cooldown. Keep the released Seedance HMAC bytes.
- [x] Estimate H3 from the v2 `h3-max` rate with the unknown-price consent path. Keep the v1 feed bytes.
- [x] Save H3 through the D6 structural verifier and play it offline in the built studio.
- [x] After merge, a pricing run publishes `h3-max` to `pricing-data` (`db0551e`, 2026-11-23). The bundle refresh is superseded by the v0.1.0 item.
- [x] `smoke` and `native-owner` pass both video journeys on hosted Linux and macOS ([CI on `6d7838d`](https://github.com/edbfi/siluet/actions/runs/45545827248)).

## Automatic Save (D9)

- [x] Save each completed image and video with no click and no extra status read; at most two images and one video transfer at once. `auto-save.test.ts`, `gallery-download.spec.ts`.
- [x] Try a failed or incomplete download three times in all, then show Download failed; Retry download reads once, never submits and saves. `auto-save.test.ts`.
- [x] Show Download failed at once for a completion without a usable link; hold an unsupported image or clip, or a WebM, on any read. `auto-save.test.ts`, `video.test.ts`, `first-saved-image.spec.ts`.
- [x] Clear an expired intent with no request; resume a paused one after one Refresh; wait for the original key. `auto-save.test.ts`, `save-intent.test.ts`.
- [x] Count no try for shutdown, restart, a refused read gate or a failed database write; recover an interrupted attempt with one read. `auto-save.test.ts`, `save-intent.test.ts`.
- [x] Keep Remove until Download again; show File missing until Download again. `auto-save.test.ts`, `gallery-download.spec.ts`.
- [x] Preserve completed-job Save behavior on current storage. Pre-release development directories are refused and kept as backups under Batch R.
- [x] Keep signed result links out of the database, logs and summaries. `auto-save.test.ts`.

## First saved video

- [x] Verify full-track sample accounting, timelines and decoder configuration in TypeScript (D6); the browser decodes the samples.
- [x] Verify credential revision, eligibility, review consent and one durable generation.
- [x] Verify read-only recovery, matching status, billing and read cooldowns.
- [x] Verify private Save, Range playback and removal across restart in the built studio.
- [x] Run local checks and verify offline playback in the built studio; hosted CI plays it on Linux `smoke` and macOS `native-owner`.
- [x] Review the implementation with council and verify the registry and Z-Image have landed.

## Owner authenticator and host recovery

- [x] Enroll, replace and disable an authenticator. Verify single-use recovery codes, two-step sign-in and recovery from exhausted attempt limits.
- [x] Rotate the owner session after a Security change. Clear reviewed drafts in sibling Image Studio and Video Studio tabs while the Security tab displays the new recovery codes.
- [x] Exercise stopped-service recovery through a terminal. Verify exclusive access, hidden password entry and reopening after interruption.
- [x] Upgrade an existing video installation and recover the owner. Reopen the saved PNG and MP4 and verify that provider model access survived.

## Local image preparation (R1a)

- [x] Clean JPEG and PNG in process. Keep upright JPEG entropy data byte-identical and verify re-encoded rotations against mapped source samples.
- [x] Hold one preparation slot per installation from admission through the stage write. Reserve staged copies in the shared 128 MiB scratch pool.
- [x] Retire staged copies with their sessions, and reclaim scratch only under the installation lock.
- [x] Clean one attached local copy automatically and preview it in Review.
- [x] Pass the hosted media-cleanup matrix on Linux x64 and ARM64 and macOS.

## Queue the attached file (R1b)

- [x] Queue one attached JPEG or PNG as a Seedream edit on Poyo.ai or ToAPIs: one upload of the staged bytes, then one edit (`queue.test.ts`, `local-file-review.spec.ts`).
- [x] Turn cleaning off only in Settings or during setup (D10); send an original only when it is one still SDR JPEG or PNG (`original.test.ts`, `settings-files.spec.ts`).
- [x] Retire staged copies when the setting changes, and prepare again in other tabs (`local-file-review.spec.ts`).
- [x] Keep a lost Queue answer replayable byte-for-byte without a second charge (`queue.test.ts`, `local-file-review.spec.ts`).
- [x] Keep the untagged preview on one canonical installation schema with an in-tree fingerprint and recovery guard (Batch R).

## Ordered files and URLs (R2)

- [x] Edit with 1–10 ordered references mixing public URLs and local JPEG/PNG files: each file uploads once in slot order, then one edit (`ordered-queue.test.ts`, `dispatch.test.ts`, `ordered-file-edit.spec.ts`).
- [x] Review renews every slot or none; Queue claims every staged file or none and names the slots to prepare again (`stages.test.ts`, `ordered-queue.test.ts`).
- [x] Start the edit only when every file slot has a usable receipt, and keep the wallet open while any upload is unknown (`file-attempt.test.ts`, `dispatch.test.ts`).
- [x] Show each file slot's outcome, the stop reason and the hosted-copy warning in Jobs (`file-state.test.ts`, `tracking.test.ts`, `file-edit.spec.ts`).
- [x] Upgrade every R1b file job to slot 1 and keep its exact replay (`media-upgrade.test.ts`, `ordered-queue.test.ts`).

## Seedance URL keyframes (R4)

- [x] Register Animate a still and First and last frame on ToAPIs after text-to-video, with partial ledger profiles (`ledger.test.ts`).
- [x] Send each frame URL exactly as trimmed in `image_with_roles` with adaptive framing; refuse duplicates, swapped or missing roles, 2,049-byte URLs and ratios with zero calls (`keyframes.test.ts`, `request.test.ts`).
- [x] Quote the advertised token rate in both modes and bind the exact frames to Review; keep frame URLs and hosts out of job rows (`video.test.ts`).
- [x] Explain a refused or unreadable frame by operation; follow asset review past automatic tracking to Save and Retry download with one POST (`video.test.ts`, `summary.test.ts`, `tracking.test.ts`).
- [x] Review both modes by keyboard at desktop and 320 px, queue once, save and reopen offline with zero frame-host reads (`seedance-keyframes.spec.ts`).
- [x] Hosted `smoke` (Linux x64) passes the keyframe journey; `native-owner` (macOS) keeps passing its existing video checks.

## Seedance source-video edit (R5a)

- [x] Register Edit video on ToAPIs after the keyframes, with a partial ledger profile (`ledger.test.ts`).
- [x] Send one source URL exactly as trimmed in `video_with_roles` with `duration: -1` and adaptive framing; refuse a duration, ratio, 1080p, wrong role or slot count, 2,049-byte URL and non-public source with zero calls (`source-edit.test.ts`, `request.test.ts`).
- [x] Quote the $6 video-input rate, bind the five edit disclosures, the generated Save limit and exact source to Review, and keep source URLs and hosts out of job rows (`video.test.ts`).
- [x] Name the source clip in confirmed refusals and failures; keep undocumented codes uncertain; follow asset review to Save, Retry download, expiry, a saved 15-second edit and a held 31.1-second edit with one POST (`video.test.ts`, `summary.test.ts`, `tracking.test.ts`).
- [x] Review by keyboard at desktop and 320 px, queue once, save and reopen offline with zero source-host reads or DNS resolutions (`seedance-source-edit.spec.ts`).
- [x] The owner decided (2026-11-25): the edit saves up to 30 s from upstream evidence, disclosed as unverified on this route, and the source-length and cost warning stays at 30 s (`registry.test.ts`, `request.test.ts`, `source-edit.test.ts`, `tracking.test.ts`).
- [x] Hosted `smoke` (Linux x64) passes the edit journey; `native-owner` (macOS) keeps passing its existing video checks ([CI on `49b1451`](https://github.com/edbfi/siluet/actions/runs/45542430661)).
