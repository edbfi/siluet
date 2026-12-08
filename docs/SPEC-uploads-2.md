# Uploads 2: local WAV and MP4 inputs — V1

**Proposed 2026-12-08, awaiting council.** The owner pulled Uploads 2 forward on 2026-12-08 (decision 5: local MP4, after local WAV as [SPEC.md](SPEC.md) orders it). This spec qualifies each cleaner and upload route together with one reviewed Video Studio operation. [Cleanup spec](SPEC-provider-media-cleanup.md#supported-media) · [Seedance edit](SPEC-seedance-video-edit.md) · [G11c public WAV](SPEC-catalog-engine.md) · [D2 docs first](decisions.md#docs-first) · [Source-video duration](decisions.md#source-video-duration-and-billed-seconds)

[SPEC-upload-activity.md](SPEC-upload-activity.md) owns progress, waiting, retries and timeouts on both legs. This spec owns what the file must be, how Siluet prepares and stages it, and which operation may send it.

## Objective

A creator attaches a local WAV or MP4 in Video Studio, where a public link works today. Siluet prepares a clean copy in TypeScript, checks it against the operation's measured input profile, and uploads it after Queue. A refused file sends zero bytes. Success means the operation's reviewed request reaches verified Save and offline playback, with the reference supplied as a local file.

## Provider evidence

Every source below was fetched on 2026-12-08 without credentials, as Markdown from the provider's documentation (SHA-256 prefix in brackets). "MB" is read as 1,000,000 bytes, the stricter reading. **Unknown** means no free source states it.

**Upload routes**

| Route | Accepts | Size | Returns | Retention | Rate and billing |
| --- | --- | --- | --- | --- | --- |
| ToAPIs `POST https://toapis.com/v1/uploads/audios` [`0c6b6743d330`] | MP3, WAV, M4A | 50 MB | `id`, public `url`, `mime_type` (example `audio/mpeg`), `size`; no `expires_at` | File API: platform default 30 days, account-configurable, via a System Access Token Siluet does not hold [`82f4bfbe5e85`]. Privacy page: "no confirmed retention period for upload objects". | Unknown; upload tariff unknown |
| ToAPIs `POST https://toapis.com/v1/uploads/videos` [`1871ab28f956`] | MP4, WebM, MOV | 50 MB | as above (`video/mp4`) | as above | Unknown |
| Poyo.ai `POST https://api.poyo.ai/api/common/upload/stream` [`a451ed0045ff`] | Video MP4, WebM, MOV, AVI, MKV; audio MP3, WAV. Type comes from the part's `Content-Type`. | Video 100 MB (413), audio 30 MB (413) | `file_id`, `file_url`, `mime_type`, `file_size`, `expires_at` (UTC, no suffix) | Deleted 72 h after upload | 10 per 60 s fixed window per user and endpoint (429). Treated as a transfer ([attachment pricing](SPEC-poyo-attachment-pricing.md)). |

Neither upload route documents an idempotency key or the MIME string it returns for WAV. Both document a public URL. Siluet cannot delete a ToAPIs upload.

**Operations that accept a local video or audio input**

| Key `(provider, model, operation)` | Input and documented limits | Siluet state | Uploads 2 disposition |
| --- | --- | --- | --- |
| ToAPIs `seedance-2-mini` `multimodal-reference-to-video` [`e7b6367ad616`] | `audio_with_roles` `reference_audio`: MP3/WAV, 2–15 s, 15 MB official, 100 MiB platform preparation; up to 3; never alone | Public WAV queues (G11c, #142) | **W1**, first slice |
| ToAPIs `seedance-2-5` `video-edit` [`668880dcbe1e`] | one `video_with_roles` `reference_video`: MP4/MOV, 2–15 s, 50 MB official, 100 MiB platform. Upstream BytePlus (recorded 2026-12-07 in the edit spec): H.264 or HEVC, 4–30 s, 300–6,000 px per edge, ratio 0.4–2.5, 24–60 fps, 200 MB, no real human faces | Public URL queues (#62) | **M1**, then **M2** |
| ToAPIs `seedance-2-mini` video references | `video_with_roles`: MP4/MOV, 2–15 s, 50 MB, up to 3, recommended total ≤ 15 s | 1–3 public URLs queue ([#124](https://github.com/edbfi/siluet/pull/124)) | **M3** |
| ToAPIs `seedance-2-5` reference audio or video | same fields as above, up to 10 each | Pending (Phase 3) | After its public-link class |
| ToAPIs `wan3.0-video`, `wan3.0-video-prime` [`2d06c45f733c`] | `video_list`: MP4/MOV, 1–15 s each, total ≤ 15 s, 100 MB per clip, up to 5; `audio_with_roles`: MP3/WAV, 1–15 s, total ≤ 15 s, 15 MB, not alone; edit is classified from the prompt, with `duration: -1` | Container paid check in progress (D2 rule 3) | After MP4 output is settled and a public-link class ships |
| ToAPIs `kling-4.0` [`0a61cd1ef872`] | `base_video` (edit, one) or reference videos: MP4/MOV, 3–30 s, 300 MB (Kling's own limit); no `audio_with_roles` | Pending | After its public-link class; 50 MB upload cap applies |
| Poyo.ai `wan3.0-reference-to-video` [`77121f8f95c7`] | `reference_video_urls`: MP4/MOV, 1–15 s, ≥ 16 fps, total ≤ 15 s, up to 5; `reference_audio_urls`: 1–5, no format or duration stated; source plus output ≤ 30 s | Image references queue (#163); video and audio untested classes | After its public-link classes |
| Poyo.ai `kling-4.0` edit [`db8ac70c1995`] | `video_url` 3–30 s; format and size unstated beyond the upload route; closed schema without the D4 field | Pending | After its public-link class and D4 acknowledgement |
| Poyo.ai `seedance-2.5` references [`9e40988d8865`] | `reference_video_urls` ≤ 10, `reference_audio_urls` ≤ 10, audio needs a visual; closed schema without the D4 field | Pending (D4) | After its public-link class |

ToAPIs reviews every media URL before generation. A first review can take minutes, each round lasts up to 20 minutes, the result is reused for the same URL on the same account, and a failed review charges no generation fee. Each documented upload example returns its own URL, so a new upload starts a new review. MKV waits until a Queue-eligible operation accepts it: every operation above names MP4 or MOV only.

## (a) WAV preparation and verification

Admission is the same with cleaning on and off (D10). A file must be exactly one little-endian `RIFF`/`WAVE` whose RIFF size covers the file, with no trailing bytes. Chunk sizes must be exact, odd chunks need their pad byte, and a file holds at most 64 chunks. It needs one `fmt ` chunk before one `data` chunk. Profile, chosen by Siluet because no provider states one:

- `WAVE_FORMAT_PCM` (1) at 16 or 24 bits, or `WAVE_FORMAT_EXTENSIBLE` with the PCM subformat, valid bits equal to container bits, and channel mask 0, `0x4` (mono) or `0x3` (stereo);
- 1 or 2 channels, 8,000–48,000 Hz;
- `blockAlign = channels × bits / 8`, `byteRate = rate × blockAlign`, and a `data` size that is a whole number of frames;
- duration (frames ÷ rate) inside the operation's bounds: 2–15 s for W1;
- attached file ≤ 32,000,000 bytes; prepared copy ≤ the operation's limit (15,000,000 bytes for W1).

Refuse with a fixed reason and the advice "Export a 16- or 24-bit PCM WAV, mono or stereo." These are refused: `RF64`, `BW64`, `RIFX`, `ds64`, float, compressed or other formats, over 2 channels, a second `fmt ` or `data`, and `data` before `fmt `. Malformed sizes and trailing bytes are refused too.

With cleaning on, write a new RIFF holding only `fmt ` (byte-identical) and `data` (byte-identical, plus its pad byte). This drops every other chunk, including `LIST`/`INFO`, `id3 `/`ID3 `, `bext`, `iXML`, `axml`, `_PMX` (XMP), `cart`, `umid`, `DISP`, `JUNK`/`PAD `, `cue `, `smpl`, `inst`, `acid`, `fact` and a `C2PA` chunk. Unknown chunks are removed rather than declined, because RIFF readers skip them. Verify by parsing the output again. The `fmt ` bytes must be equal, so sample format, rate, channel count and mask are unchanged. The frame count must be equal, and the `data` payloads must be byte-identical (SHA-256 of each). The output's chunks must be exactly `fmt `, `data`. With cleaning off, the admitted bytes travel unchanged, and Review says their metadata reaches the provider.

## (b) MP4 preparation: TypeScript remux, no transcode

**Admission.** Admit one self-contained MP4 (`ftyp` major brand from D6's list; QuickTime `qt  ` is refused). It holds one H.264 track and, from M2, at most one AAC-LC track, with D6's codec, SDR and edit-list rules. These are refused before any transfer:

- fragmentation (`moof`, `mvex`, `sidx`, `styp`, `mfra`) and encryption (`encv`, `enca`, `sinf`, `pssh`, `senc`, `saiz`, `saio`);
- external data references and a top-level `meta`;
- any `uuid` other than the recognized C2PA manifest box;
- extra tracks, timed metadata, captions and chapters (`tref`), `elng` with private-use subtags, `colr` of type `prof`, and other unlisted sample-entry children;
- HDR, a sample over 8 MiB, a `moov` over 4 MiB, and bytes after the last box.

The input profile replaces D6's Save bounds. For M1 it allows 4–15 s presented duration (the measured intersection in [D2](decisions.md#source-video-duration-and-billed-seconds)), 24–60 fps mean rate, 300–6,000 px per edge, width ÷ height 0.4–2.5, and 50,000,000 bytes prepared (60,000,000 attached).

**Remux.** Write `ftyp` (unchanged), then the rewritten `moov`, then one new `mdat`. Copy each chunk's samples into the new `mdat` in their original file order, and rewrite only `stco`/`co64`, keeping its type. Bytes inside the old `mdat` that no sample references are dropped. The remux changes only these things:

- **Removes** `udta` and `meta` at the movie and track levels (location `©xyz`, `ilst`/`keys` including `com.apple.quicktime.*`, encoder `©too`, track names), `iods`, `free`/`skip`/`wide`, and the recognized top-level C2PA `uuid` box (an [amendment](SPEC-provider-media-cleanup.md#supported-media), recognized by [content-credentials.ts](../src/lib/server/services/video-media/content-credentials.ts)).
- **Rewrites** each `hdlr` name to an empty string, and zeroes the creation and modification times in `mvhd`, `tkhd` and `mdhd`.
- **Removes** H.264 SEI NAL units whose every payload is `user_data_unregistered` (type 5, where x264 writes its settings). A SEI that mixes type 5 with other payloads is refused. Only the affected `stsz` entries change.

Everything else is kept byte for byte: `mvhd`/`tkhd`/`mdhd` other fields, matrices, `elst`, `stsd` (`avcC`, `pasp`, `colr`, `clap`, `btrt`, `esds`), `stts`, `ctts`, `stss`, `stsc`, `sdtp`, `sgpd`/`sbgp`, language, track IDs and order, and every other NAL unit and AAC access unit.

**Verification.** Inspect the output again under the same profile. Compare track layout, `stsd` bytes, timescales, durations, edit lists, every timing and sync table, and `stsz` except the declared SEI removals. Then stream both files in sample order and require each output sample to equal its source sample with only the removed NAL units missing. Stage the copy only after it passes `verifyVideoFile`'s structure rules under the input profile. With cleaning off, the same admission applies, and the attached bytes travel unchanged with their metadata and C2PA box.

**AAC (M2).** The approved rule declines AAC with opaque data or fill payloads. M2 walks each AAC-LC `raw_data_block` in TypeScript (ISO/IEC 14496-3 syntax with its Huffman tables, no decode). It refuses any `ID_DSE` and any `ID_FIL` extension other than `EXT_FILL` padding, and keeps access units byte-identical.

**Reuse map.** Refactor rather than fork:

- [verify-video.ts:37](../src/lib/server/services/video-media/verify-video.ts) `verifyVideoFile`: the top-level walk, positional reads, `ftyp`/`moov`/`mdat` spans and the C2PA position check. It needs a profile argument in place of `seconds`.
- [mp4-boxes.ts:15](../src/lib/server/services/video-media/mp4-boxes.ts) `movieRules`, `boxHeader` (:34), `boxWalker` (:54), `only`, `fields`. Preparation gets its own rule table, which admits the removable boxes so it can drop them. Save keeps D6's table.
- [mp4.ts:299](../src/lib/server/services/video-media/mp4.ts) `inspectMovie`, with `timing` (:69), `placement` (:101), `presentation` (:149) and `track` (:243). Split these into a parsed-movie reader that returns per-track sample tables and chunk spans, which both Save and the remux consume. Save's outputs and tests stay unchanged.
- [avc.ts:105](../src/lib/server/services/video-media/avc.ts) `checkAvcConfig` and `readSps`; [aac.ts:41](../src/lib/server/services/video-media/aac.ts) `checkAacConfig`; [container.ts:25](../src/lib/server/services/video-media/container.ts) `refuseEbml` (MKV/WebM get their own refusal); [limits.ts:20](../src/lib/server/services/video-media/limits.ts) `pictureFits` stays Save-only.
- [webp-c2pa.ts:26](../src/lib/server/services/media-cleanup/webp-c2pa.ts) `isC2paStore` recognizes the WAV `C2PA` chunk's store.

## (c) Staging, memory and disk

Today the body is read into memory under a 30 s preparation slot, with 32,000,000 bytes at the listener. The cleaned copy goes to a 128 MiB scratch pool, and dispatch buffers it in memory (32,000,000-byte quota) before streaming it in 64 KiB pulls ([preparation.ts:167](../src/lib/server/services/media-cleanup/preparation.ts), [stages.ts:72](../src/lib/server/services/media-staging/stages.ts), [transfer.ts:24](../src/lib/server/services/file-edit/transfer.ts)).

- **W1** fits today's path: the attached WAV is at most 32,000,000 bytes, and the copy is at most 15,000,000 bytes.
- **S2** adds a streamed path for audio and video kinds:
  - **Receive.** Stream the body to `<data>/scratch/source/<uuid>` (mode 0600, exclusive create) with a running SHA-256 and byte count. The request must declare `Content-Length`, which must not exceed the kind's attached limit, so the reservation and the browser's progress total are known. Receiving holds one per-installation receive permit, not the preparation slot.
  - **Prepare.** Preparation then takes the existing slot and its 30 s deadline. It reads by position with buffers of at most 1 MiB. It holds the `moov`, the expanded sample tables and two samples for comparison.
  - **Dispatch.** Dispatch opens the claimed stage with `O_NOFOLLOW`, re-hashes it, then streams the same descriptor in 64 KiB pulls, with no whole-file buffer.
  - **Listener limit.** The hook keeps 512 KiB elsewhere and 32,000,000 bytes for image staging. The listener rises to the largest admitted attached limit: 60,000,000 bytes for M1, and 100,000,000 bytes only when a Poyo.ai video route is admitted.
- **Disk budget.** Audio and video stages reserve from their own 256 MiB pool, separate from the image pool. One preparation (source plus copy) and two staged clips fit within it. Admission also refuses when the volume's free space would fall below 512 MiB after the reservation. The scratch rules stay: idle expiry, deletion after dispatch, failure, removal or sign-out, and reclaim at boot under the installation lock.
- **Memory budget.** Peak RSS must not grow with file size. Measure WAV preparation at 32,000,000 bytes attached and MP4 preparation at 60,000,000 bytes, with maximum sample count and 8 MiB samples, each alone in a fresh Bun process. Then rerun the [D5 combined scenario](decisions.md#gallery-image-limits-g13b) with one audio/video preparation and one streamed dispatch in place of the D7 cleanup. Run this in the `Media cleanup` jobs on Linux x64, Linux arm64 and macOS arm64 (`macos-15`). Each ceiling is 1.5 × the worse runner, rounded up to 32 MiB. The combined case must stay within 2,464 MiB, and each preparation within 30 s.
- **Browser progress.** Byte-level browser-to-server progress, its transport, and the upload deadline sized to the file belong to [SPEC-upload-activity.md](SPEC-upload-activity.md). This spec requires only the declared length and the phases received → preparing → ready. W1 needs neither. M1 waits for both.

## (d) Per-operation enablement

Enable a local kind on one exact key only when every one of these holds:

- the provider documents the format for that input;
- its public-link class is verified in Siluet;
- its upload route is named;
- the operation's limits are encoded in its input profile;
- the operation passes D4 and D6 as it does today.

Review keeps the operation's quote, Save limit, disclosures and acceptance. The link-specific sentences change to file wording:

- "Queue uploads the prepared file to ToAPIs' public file hosting, then sends its link. ToAPIs keeps uploads under its file retention (30 days by default, set per account); Siluet cannot delete them."
- For Poyo.ai: "Poyo.ai deletes uploads after 72 hours."
- Review states the measured duration, frame size, codec and size, and the preparation mode.

Spending is unchanged: Seedance 2.5 edit keeps its video-input rate and unknown-total consent, Mini keeps G11c's, and the ToAPIs upload cost stays unknown with consent. The [attachment pricing](SPEC-poyo-attachment-pricing.md) rules apply on Poyo.ai.

A measured file outside the profile refuses Review. The edit's warning that a source over 15 seconds can be charged becomes this refusal for local files. The terms digest binds the profile version, the measured facts, the stage digest and the upload route. Each Queue sends one upload and one submission, under the upload-activity rules.

**Fixtures (fresh, in CI, no network).**

- **WAV.** Synthetic PCM generated in the test, at 16 and 24 bits, mono and stereo, at the 2 s and 15 s bounds. Plant markers in every removable chunk, then make refusal fixtures for each refused shape.
- **MP4.** Derive from the committed `tests/fixtures/video/h264-aac.mp4` with [mp4-boxes.ts](../tests/fixtures/video/mp4-boxes.ts) for structure tests. Plant markers in `udta`, `meta`, `hdlr`, dates, an x264 SEI, unreferenced `mdat` bytes and a C2PA box, and run ExifTool as the oracle.
- **New MP4 fixture.** The built-app journey needs one new decodable H.264 fixture within M1's profile (at least 300 px and 4 s). Author it once, and record the tool and command in its test file as test-only provenance.
- **Per route:**
  - upload acceptance;
  - confirmed upload rejection (400 unsupported, 400 or 413 too large);
  - uncertain upload (timeout, 5xx, contradictory receipt);
  - a stored but unusable receipt (MIME or size mismatch, non-HTTPS URL);
  - confirmed submit failure (`invalid_private_assets`);
  - uncertain submission with a matching and a mismatched lookup;
  - throttling;
  - expiry;
  - failed download, then Retry download;
  - replay across restart;
  - zero bytes on each refusal, stale consent, a changed setting or an unsafe destination;
  - a built-app journey to verified Save and offline reopen.

## (e) Credentials, media access, retention and redaction

- **Credentials.** Upload and submission use the reviewed model key revision. The key goes only to the named API host, over the pinned public address, HTTPS, with no redirects or proxy ([file-post.ts](../src/lib/server/providers/file-post.ts)). Siluet never asks for a ToAPIs System Access Token.
- **Media access.** Sources and copies stay private to owner, session and draft (0600, inside the private data folder). The browser receives only the descriptor and measured facts. V1 offers no audio or video preview. Originals are released after preparation, and copies follow the [scratch rules](SPEC-provider-media-cleanup.md#tools-and-release-checks).
- **Provider retention.** Review states the provider's retention as quoted above. A hosted URL lives only in dispatch memory and is never stored, logged or shown, as for images.
- **Redaction.** Logs, diagnostics, the owner's requested log view and support snippet, job rows and browser storage may carry these fields:
  - kind, provider, route path and HTTP status;
  - allowlisted provider codes, outcome class, byte size, measured duration and attempt count.

  They never carry:
  - file names or paths, metadata values or chunk contents;
  - sample bytes, upload IDs, hosted URLs, signed queries or raw provider messages.

## (f) Slices and acceptance

1. **W1 · local WAV on ToAPIs Seedance 2 Mini image+audio (smallest end-to-end).** The audio slot takes a public link or a local WAV. Siluet stages the WAV through today's in-memory path, uploads it to `/v1/uploads/audios` as `reference.wav` (`audio/wav`), and sends G11c's exact body with the returned URL. The receipt's MIME must be one of `audio/wav`, `audio/x-wav`, `audio/wave` or `audio/vnd.wave`, and its size must match. *Accept when:*
   - (a) holds for all WAV fixtures, with zero uploads on each refusal;
   - the golden body equals G11c's, with one upload and one POST;
   - every listed fixture passes;
   - Chromium and Firefox complete the journey through Save and offline reopen;
   - WAV preparation peak RSS is measured on the three runners.
2. **S2 · streamed staging and dispatch.** Implement (c). WAV moves onto it with identical staged bytes. *Accept when:*
   - peak RSS is independent of size;
   - the pool, free-space, receive-permit and length refusals send zero bytes;
   - interruption and restart reclaim everything;
   - the combined budget holds on all three runners.
3. **M1a · MP4 remux library.** Implement (b) without AAC: inspect, remux, verify, and refactor the reuse map. *Accept when:*
   - every Save test and the D11 release clips still pass `verifyVideoFile`;
   - removal markers are absent under ExifTool;
   - sample comparison and refusal fixtures pass;
   - the 60,000,000-byte memory figure is recorded.
4. **M1b · local MP4 source on ToAPIs Seedance 2.5 edit (video-only).** Use `/v1/uploads/videos` with the `source.mp4` (`video/mp4`) role `reference_video`. This needs S2, M1a and the upload-activity deadline and progress. *Accept when:*
   - 3.9 s and 15.1 s clips are refused before transfer;
   - a 15 s source edit saves under the 15 s limit;
   - every listed fixture and the journey pass.
5. **M2 · AAC-LC audio track** in local MP4 sources, under the AAC walk.
6. **M3 · local MP4 on Seedance 2 Mini video references** (1–3, total ≤ 15 s).

Later rows (Wan 3.0, Kling 4.0, Seedance 2.5 references, Poyo.ai routes) follow the table's gates, each as its own slice.

## Boundaries

- **Always:**
  - TypeScript only, with no native tool or new package (D1);
  - fixed refusal reasons with no metadata values;
  - fresh fixtures;
  - the local checks before commit.
- **Ask first:**
  - any live upload or generation (D2 heads-up);
  - raising the 256 MiB pool, the listener limit or the D5 ceiling;
  - admitting MOV, HEVC, float WAV or MKV.
- **Never:**
  - send the original as a fallback;
  - store or log hosted URLs;
  - reuse an upload across jobs;
  - transcode.

## Open questions

1. Which MIME string do the ToAPIs and Poyo.ai routes return for WAV, and does ToAPIs' video receipt carry `expires_at`? W1 accepts the listed WAV equivalents meanwhile. One heads-up check would settle it: one upload each to `/v1/uploads/audios` and `/v1/uploads/videos`, with no generation. Neither route documents a charge.
2. The council must confirm the amendment that lets cleaning remove a recognized MP4 C2PA box. Provider clips Siluet saves keep theirs (D6), so without the amendment a creator could not re-edit most of Siluet's own output.
3. The council must confirm M2's reading of "fill payloads" as everything except `EXT_FILL` padding.
4. ToAPIs' retention conflict (30-day file default against "no confirmed period") stays disclosed. Siluet holds no token that could shorten it.
5. Whether ToAPIs accepts 24-bit or extensible WAV, or a 60 fps source, is unverified. A paid generation would prove only one combination, so none is proposed.

## Out of scope (deferred)

- MKV, MOV, HEVC and WebM inputs: no Queue-eligible operation needs them first.
- Audio and video previews in Review: they need a streamed preview read budget.
- Reusing an upload across jobs: specified never.
- MP3 and M4A cleaners: WAV comes first.
- Poyo.ai routes: they wait on their public-link classes.
