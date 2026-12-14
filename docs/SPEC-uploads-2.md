# Uploads 2: local WAV and MP4 inputs — V1

**Proposed 2026-12-08, approved after council round 3 (2026-12-09)**, revised with the [upload pricing check](decisions.md#upload-pricing-check) and the approved upload activity and diagnostics specs, which round 2 amends ([upload activity §8](SPEC-upload-activity.md#8-amendments), [diagnostics](SPEC-diagnostics.md#upload-events)). The council approved removing the recognized MP4 C2PA box and settled the AAC fill rule (below). The owner [pulled Uploads 2 forward](decisions.md#uploads-2-pulled-forward) on 2026-12-08: local MP4 after local WAV, as [SPEC.md](SPEC.md) orders it. This spec qualifies each cleaner and upload route together with one reviewed Video Studio operation. [Cleanup spec](SPEC-provider-media-cleanup.md#supported-media) · [Seedance edit](SPEC-seedance-video-edit.md) · [G11c public WAV](SPEC-catalog-engine.md) · [D2 docs first](decisions.md#docs-first) · [Source-video duration](decisions.md#source-video-duration-and-billed-seconds)

[Upload activity](SPEC-upload-activity.md) owns progress, staging drafts and generations, Queue when ready, waiting, retries, timeouts and when each `upload.*` event fires. Its approved [D2 batch revision](SPEC-upload-activity.md#open-batches-and-hosted-copies) applies to qualified WAV and MP4 alongside local images. [Diagnostics](SPEC-diagnostics.md) owns the events' names, detail keys and redaction. This spec owns what the file must be, how Siluet receives, prepares and stages it, and which operation may send it. Its staging route owns the body limit, the declared length and the receive deadline.

## Objective

A creator attaches a local WAV or MP4 in Video Studio on an operation qualified for that input. Siluet prepares a clean copy in TypeScript, checks it against the operation's measured input profile, and uploads it after Queue. A refused file sends zero bytes. Success means the operation's reviewed request reaches verified Save and offline playback, with the reference supplied as a local file.

## Provider evidence

Model sources were fetched as Markdown on 2026-12-08. The upload and retention [pins](SPEC-upload-activity.md#evidence) were verified again on 2026-12-10. "MB" is read as 1,000,000 bytes, the stricter reading. **Unknown** means no free source states it.

**Provider-documented upload routes**

| Route | Accepts | Size | Returns | Rate and billing |
| --- | --- | --- | --- | --- |
| ToAPIs `POST /v1/uploads/audios` ([docs](https://docs.toapis.com/docs/en/api-reference/uploads/audios.md) `cd81bb124a16`) | MP3, WAV, M4A | 50 MB; 400 for unsupported or too large | `id`, public `url`, `mime_type` (example `audio/mpeg`), `size`; no `expires_at` | Rate unknown; no tariff documented, and no charge observed in the [upload pricing check](decisions.md#upload-pricing-check) |
| ToAPIs `POST /v1/uploads/videos` ([docs](https://docs.toapis.com/docs/en/api-reference/uploads/videos.md) `979b4fdb7814`) | MP4, WebM, MOV | as above | as above (`video/mp4`) | as above |
| Poyo.ai `POST https://api.poyo.ai/api/common/upload/stream` ([docs](https://docs.poyo.ai/api-manual/file-series/upload-stream.md) `a451ed0045ff`) | Video MP4, WebM, MOV, AVI, MKV; audio MP3, WAV. Type comes from the part's `Content-Type`; 400 otherwise. | Video 100 MB, audio 30 MB (413) | `file_id`, `file_url`, `mime_type`, `file_size`, `expires_at` (UTC, no suffix) | 10 per 60 s fixed window per user and endpoint (429). Treated as a transfer ([attachment pricing](SPEC-poyo-attachment-pricing.md)); no charge observed in the check. |

ToAPIs paths are relative to the adapter’s configured origin. The [catalog contract](SPEC-catalog-engine.md) records the origin used for dispatch and diagnostics.

Neither upload route documents an idempotency key, and a repeated upload is stored as a new file. Both document a public URL. In the [upload pricing check](decisions.md#upload-pricing-check) both receipts gave a WAV `audio/wav` and an MP4 `video/mp4`, Poyo.ai's `expires_at` was 72 hours out, and ToAPIs' receipts carried no expiry.

**Retention.** See [upload activity](SPEC-upload-activity.md#what-a-retry-means) for Review wording, and its [provider evidence](SPEC-upload-activity.md#evidence) for the upload and retention retrieval time and full digests. ToAPIs' file API sets a platform default of 30 days, configurable per account ([set retention](https://docs.toapis.com/docs/en/api-reference/account/files/set-retention.md) `82f4bfbe5e85`). Retention and deletion requests need a System Access Token, which model keys cannot replace and which Siluet does not hold. ToAPIs gives no single retention period for uploads or their accessible URLs ([Data retention](https://toapis.com/data-retention), accessed 2026-12-10). Poyo.ai deletes uploads 72 h after upload. General provider privacy guidance lives in the README ([Provider privacy notices](decisions.md#provider-privacy-notices)).

**Operations that accept a local video or audio input**

| Key `(provider, model, operation)` | Input and documented limits | Siluet state | Uploads 2 disposition |
| --- | --- | --- | --- |
| ToAPIs `seedance-2-mini` `multimodal-reference-to-video` ([docs](https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation.md) `8159090d1eb1`) | `audio_with_roles` `reference_audio`: MP3/WAV, 2–15 s, 15 MB official, 100 MiB platform preparation; up to 3; never alone | Queue accepts public WAV (G11c, #142) and local WAV (W1, S2) | **W1**, first slice |
| ToAPIs `seedance-2-5` `video-edit` ([docs](https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation.md) `93674d2be433`, checked 2026-12-13) | Siluet sends one `video_with_roles` `reference_video`. ToAPIs lists MP4/MOV, 2–30 s per clip and 30 s total, 50 MB official, 100 MiB platform. Upstream [BytePlus](https://docs.byteplus.com/en/docs/ModelArk/1520757) (rendered page, checked 2026-12-08): H.264 or HEVC, 4–30 s, 300–6,000 px per edge, total pixels 407,696–8,847,360 for the 2.5 series, ratio 0.4–2.5, 24–60 fps, 200 MB, no real human faces | Queue accepts a public URL (#62) or one local H.264 MP4 with optional AAC-LC audio (M1b and M2) | **M1**, then **M2** |
| ToAPIs `seedance-2-5-flash` `video-edit` ([docs](https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5-flash/generation.md) `d75d19fe9026`) | `video_with_roles`: MP4/MOV, 2–30 s per clip, 30 s total, 50 MB official, 100 MiB platform preparation | Public links stay held. Local files stay held until G11d admission. Only one measured 4–15 s video-only M1a clip at 480p/720p may qualify. | [G11d measured qualification](SPEC-catalog-engine.md#g11d--seedance-25-flash-measured-local-source-edit) after S2 and M1b |
| ToAPIs `seedance-2-mini` video references | `video_with_roles`: MP4/MOV, 2–15 s, 50 MB, up to 3, recommended total ≤ 15 s | 1–3 public URLs queue ([#124](https://github.com/edbfi/siluet/pull/124)) | **M3** |
| ToAPIs `seedance-2-5` reference audio or video | same fields as above, up to 10 each; audio-only references are supported | Pending (Phase 3) | After its public-link class |
| ToAPIs `wan3.0-video`, `wan3.0-video-prime` ([docs](https://docs.toapis.com/docs/en/api-reference/videos/wan3.0/generation.md) `2d06c45f733c`) | `video_list`: MP4/MOV, 1–15 s each, total ≤ 15 s, 100 MB per clip, up to 5; `audio_with_roles`: MP3/WAV, 1–15 s, total ≤ 15 s, 15 MB, not alone; edit is classified from the prompt, with `duration: -1` | `wan3.0-video` settled MP4 (#160); Prime's check pending | After its public-link classes |
| ToAPIs `kling-4.0` ([docs](https://docs.toapis.com/docs/en/api-reference/videos/kling-4.0/generation.md) `0a61cd1ef872`) | `base_video` (edit, one) or reference videos: MP4/MOV, 3–30 s, 300 MB (Kling's own limit); no `audio_with_roles` | Pending | After its public-link class; 50 MB upload cap applies |
| Poyo.ai `wan3.0-reference-to-video`, `wan3.0-prime-reference-to-video` ([Standard](https://docs.poyo.ai/api-manual/video-series/wan-3-0-video.json) `4819184cec86`, [Prime](https://docs.poyo.ai/api-manual/video-series/wan-3-0-video-prime.json) `c84a990d2276`) | `reference_video_urls` takes 1–5 MP4/MOV clips of 1–15 s at ≥16 fps, total ≤15 s and source plus output ≤30 s. `reference_audio_urls` takes 1–5 clips with no format or duration stated. | Image references queue (#163). [G8e](SPEC-catalog-engine.md#g8e--wan-30-public-video-guidance) covers one public video. Audio remains unqualified. | After each public-link class and §D qualification |
| Poyo.ai `kling-4.0` edit ([docs](https://docs.poyo.ai/api-manual/video-series/kling-4-0.md) `db8ac70c1995`) | `video_url` 3–30 s; format and size unstated beyond the upload route; closed schema without the D4 field | Pending | After its public-link class and D4 acknowledgement |
| Poyo.ai `seedance-2.5` references ([docs](https://docs.poyo.ai/api-manual/video-series/seedance-2.5.md) `33f507ca1983`) | `reference_video_urls` ≤ 10, `reference_audio_urls` ≤ 10, audio needs a visual; closed schema without the D4 field | Pending (D4) | After its public-link class |

ToAPIs reviews every media URL before generation. A first review can take minutes, each round lasts up to 20 minutes, the result is reused for the same URL on the same account, and a failed review charges no generation fee. Each documented upload example returns its own URL, so a new upload starts a new review. MKV waits until a Queue-eligible operation accepts it: every operation above names MP4 or MOV only.

## (a) WAV preparation and verification

Admission is the same with cleaning on and off (D10), and the operation's size limit applies to the bytes sent in either mode. A file must be exactly one little-endian `RIFF`/`WAVE` whose RIFF size covers the file, with no trailing bytes. Chunk sizes must be exact, odd chunks need their pad byte, and a file holds at most 64 chunks. It needs one `fmt ` chunk before one `data` chunk, and the `data` pad byte, if any, must be zero. Profile, chosen by Siluet because no provider states one:

- `fmt ` of exactly 16 bytes, 18 with `cbSize` 0, or 40 with `cbSize` 22;
- 16 or 24 bits, as `WAVE_FORMAT_PCM` (1) in a 16- or 18-byte `fmt `, or as `WAVE_FORMAT_EXTENSIBLE` (0xFFFE) in a 40-byte `fmt ` with the PCM subformat GUID `00000001-0000-0010-8000-00aa00389b71` and valid bits equal to container bits;
- mono with channel mask 0 or `0x4`, or stereo with mask 0 or `0x3`;
- 8,000–48,000 Hz;
- `blockAlign = channels × bits / 8`, `byteRate = rate × blockAlign`, and a `data` size that is a whole number of frames;
- duration (frames ÷ rate) inside the operation's bounds: 2–15 s for W1;
- attached file ≤ 32,000,000 bytes; bytes sent ≤ the operation's limit (15,000,000 for W1).

Refuse with a fixed reason and the advice "Export a 16- or 24-bit PCM WAV, mono or stereo." These are refused: `RF64`, `BW64`, `RIFX`, `ds64`, float, compressed or other formats, over 2 channels, a second `fmt ` or `data`, and `data` before `fmt `. Chunks that change playback are refused too: `plst`, `LIST` of type `wavl`, and `slnt`. Malformed sizes and trailing bytes are refused.

With cleaning on, write a new RIFF holding only `fmt ` (byte-identical) and `data` (byte-identical, then a 0x00 pad byte when its size is odd). This drops every other chunk, including `LIST`/`INFO` and `LIST`/`adtl`, `id3 `/`ID3 `, `bext`, `iXML`, `axml`, `_PMX` (XMP), `cart`, `umid`, `DISP`, `JUNK`/`PAD `, `cue `, `smpl`, `inst`, `acid`, `fact` and a `C2PA` chunk. Unknown chunks are removed rather than declined, because RIFF readers skip them, so no chunk is recognized by content. Verify by parsing the output again. The `fmt ` bytes must be equal, so sample format, rate, channel count and mask are unchanged. The frame count must be equal, and the `data` payloads must be byte-identical (SHA-256 of each). The output's chunks must be exactly `fmt `, `data`. With cleaning off, the admitted bytes travel unchanged, and Review says their metadata reaches the provider.

## (b) MP4 preparation: TypeScript remux, no transcode

**Admission.** The same admission and input profile apply with cleaning on and off (D10), and the operation's size limit applies to the bytes sent in either mode. Admit one self-contained MP4 whose `ftyp` major and compatible brands are all on D6's list ([`brands`](../src/lib/server/services/video-media/mp4.ts#L51); D6 checks only the major brand, and QuickTime `qt  ` is refused). It holds one H.264 track and, from M2, at most one AAC-LC track, with D6's codec, SDR and edit-list rules. These are refused before any transfer:

- fragmentation (`moof`, `mvex`, `sidx`, `styp`, `mfra`) and encryption (`encv`, `enca`, `sinf`, `pssh`, `senc`, `saiz`, `saio`);
- external data references and a top-level `meta`;
- any `uuid` other than one C2PA manifest box in D6's position (after `ftyp`, before `moov` and every `mdat`), including any other C2PA carrier;
- extra tracks, timed metadata, captions and chapters (`tref`), every `elng` (Save's `mdia` table does not admit it, and `mdhd` keeps the packed language), `colr` of type `prof`, `stz2`, and other unlisted sample-entry children;
- sample groups other than `roll` and `prol`, as [the shared track reader checks](../src/lib/server/services/video-media/mp4.ts#L342), and any sample table the remux keeps byte for byte (`stss`, `sdtp`, `sgpd`, `sbgp`, `stts`, `ctts`, `stsc`, `elst`) whose version, flags, entry count, entry size or per-entry fields do not account for its payload exactly. Save checks only the grouping type of `sgpd` and `sbgp` and leaves `stss` and `sdtp` unread, so admission checks each table's full layout against the track's sample count, and bytes after the last entry are refused;
- a fixed-layout box whose payload size differs from its version's or type's layout: `mvhd`, `tkhd`, `mdhd`, `vmhd`, `smhd`, `colr`, `pasp`, `clap` and `btrt`. `avcC` must end after the last PPS, or after the 4-byte High-profile extension with `numOfSpsExt` 0. `esds` may hold only descriptors 03, 04, 05 and 06, each consumed exactly;
- H.264 NAL types other than 1, 5, 6, 7, 8, 9, 10, 11 and 12, a filler NAL (12) whose payload is not 0xFF bytes followed by the `0x80` trailing bits, an in-band SPS or PPS that is not byte-identical to one in `avcC`, and SEI payload types other than 0, 1, 6 and the removable 5. This refuses 4 (ITU-T T.35 captions and HDR10+), 137 and 144;
- an `avcC` profile or level that fails to cover any included SPS, including unused sets. The profile check uses the SPS profile and applicable cross-profile flags. High admits Main and Main-compatible Baseline. The advertised compatibility flags must hold for every SPS. These are bounded declaration and syntax checks. Full Annex A level conformance is outside this check. [ISO/IEC 14496-15:2024 §5.3.2.1](https://www.iso.org/standard/89118.html) · [ITU-T H.264 §7.4.2.1.1 and Annex A.2](https://www.itu.int/rec/T-REC-H.264-202606-I/en)
- a signalled `pic_struct` that conflicts with the primary coded picture. For frames, 0 requires equal top and bottom field order counts, 3 and 5 require top ≤ bottom, and 4 and 6 require bottom ≤ top. Values 7 and 8 require equal counts and `fixed_frame_rate_flag` set to 1. For single fields, 1 requires top and 2 requires bottom. This check is per picture and leaves output-order field cadence to the decoder. A stock x264 `tff=1` export can signal 3 on a frame whose bottom count is lower than its top count. Both cleaning modes refuse that clip, even if a decoder plays it. [ITU-T H.264 V16 (06/2026), §D.2.3, Table D-1, pp. 355–357](https://www.itu.int/rec/dologin_pub.asp?id=T-REC-H.264-202606-I%21%21PDF-E&lang=e&type=items#page=380)
- two primary coded pictures in one sample, including separate top and bottom field pictures (PAFF) packed into one sample. A frame picture with macroblock-adaptive frame/field coding (MBAFF) fits the one-picture rule. [ISO/IEC 14496-15:2024 §3.1.8](https://www.iso.org/standard/89118.html) · [ITU-T H.264 §7.4.1.2.4](https://www.itu.int/rec/T-REC-H.264-202606-I/en)
- length prefixes (`lengthSizeMinusOne + 1` bytes) that do not cover each sample exactly, malformed NAL units or SEI messages (parsed after removing emulation-prevention bytes), and a sample that SEI removal would empty, since [sample placement](../src/lib/server/services/video-media/mp4.ts#L183) refuses empty samples;
- HDR, a sample over 8 MiB, a `moov` over 4 MiB, and bytes after the last box. A file that ends inside a box (`TruncatedVideoError`) gets its own fixed refusal.

**Input profile.** It replaces D6's Save bounds. The checks are exact integer and BigInt rational comparisons, with no +1 s Save allowance. For M1:

- the video track's presented duration (its edit, or its media duration without one), its media duration (`stts` total) and the `mvhd` duration each lie in [4 s, 15 s], the upstream 4 s minimum through the local remux profile’s 15 s maximum in [D2](decisions.md#source-video-duration-and-billed-seconds), so a short edit cannot hide a longer timeline that is still uploaded. A leading empty edit is refused, since no provider documents how it counts;
- at most 900 video samples (60 × 15 s) and, from M2, ⌈15 × 48,000 ÷ frame length⌉ + 17 audio samples, checked against each table's declared counts before any table is expanded. From M2, the audio track's media duration (`stts` total) is at most 15 s plus D6's priming allowance of 17 access units ([limits.ts:33](../src/lib/server/services/video-media/limits.ts)), so an edit cannot hide a longer audio timeline either;
- mean frame rate from the media timeline before edits: with *n* video samples, media timescale *s* and `stts` total *d*, 24·*d* ≤ *n*·*s* ≤ 60·*d*;
- for the sample entry's width *w* and height *h* (the SPS cropped size, which D6 matches): 300 ≤ *w*, *h* ≤ 6,000, 407,696 ≤ *w*·*h* ≤ 8,847,360, 2·*h* ≤ 5·*w* and 2·*w* ≤ 5·*h*;
- at most 60,000,000 bytes attached and 50,000,000 bytes sent.

**Remux.** Write `ftyp` (unchanged), then the rewritten `moov`, then one new `mdat`. Copy each chunk's samples into the new `mdat` in their original file order, and rewrite only `stco`/`co64`, keeping its type. Bytes inside the old `mdat` that no sample references are dropped. The remux changes only these things:

- **Removes** `udta` and `meta` at the movie and track levels (location `©xyz`, `ilst`/`keys` including `com.apple.quicktime.*`, encoder `©too`, track names), `iods`, `free`/`skip`/`wide`, and the recognized C2PA box (council-approved [amendment](SPEC-provider-media-cleanup.md#supported-media), recognized by [content-credentials.ts](../src/lib/server/services/video-media/content-credentials.ts)). With cleaning off, the box travels unchanged.
- **Rewrites** each `hdlr` canonically (zero `pre_defined` and `reserved`, empty name), zeroes the 32-byte `avc1` `compressorname`, and zeroes the creation and modification times in `mvhd`, `tkhd` and `mdhd`.
- **Removes** H.264 SEI NAL units whose every payload is `user_data_unregistered` (type 5, where x264 writes its settings). A SEI that mixes type 5 with other payloads is refused. Only the affected samples' sizes change; a uniform `stsz` (`sample_size` ≠ 0) becomes a per-sample table.
- **Zeroes** AAC `EXT_FILL` payload bits (M2, below).

Everything else is kept byte for byte: `mvhd`/`tkhd`/`mdhd` other fields, matrices, `elst`, `stsd` other than `compressorname` (`avcC`, `pasp`, `colr`, `clap`, `btrt`, `esds`), `stts`, `ctts`, `stss`, `stsc`, `sdtp`, `sgpd`/`sbgp`, language, track IDs and order, and every other NAL unit and AAC access unit.

**Box rules.** Three tables, each tested on its own:

1. **Save** keeps D6's `movieRules` unchanged.
2. **Preparation admission** adds the removable boxes where they occur (`udta` and `meta` in `moov` and `trak`, `iods`, `free`, `skip` and `wide`) and the C2PA box in D6's position.
3. **Cleaned-output verification** forbids every removable box and every `uuid`. It checks each retained sample table's full layout as admission does, refusing trailing bytes, and requires zeroed `mvhd`, `tkhd` and `mdhd` dates, canonical `hdlr`s, a zeroed `compressorname`, and one `mdat` whose payload is exactly the sum of the sample sizes.

**Verification.** Inspect the output again under the input profile and the cleaned-output table. Compare track layout, `stsd` bytes except `compressorname`, timescales, durations, edit lists and every timing and sync table. `stsz` must match except the declared SEI removals. Then stream both files in sample order. Each output sample must equal its source sample with only the removed NAL units missing, or with only the zeroed fill bits changed. Stage the copy only after it passes `verifyVideoFile`'s structure rules under the input profile. With cleaning off, the attached bytes travel unchanged with their metadata and C2PA box.

**AAC (M2).** Admission requires `checkAacConfig` to report `plain: true` (no SBR or PS signalled), which Save does not. For input, accept indexed or explicit rates from 7,350 to 48,000 Hz so a low declared rate cannot stretch the 17-unit priming allowance beyond the indexed range. Refuse dependent streams or core coders, whole trailing configuration bytes and any SL descriptor other than predefined 2. Presented audio must be at most 15 seconds, with no priming allowance. With audio, Review shows the longest of the movie duration (`mvhd`), the video-only duration and the presented soundtrack. The movie header can differ from the longest presented track by one movie tick.

M2 walks each AAC-LC `raw_data_block` in TypeScript (ISO/IEC 14496-3 syntax with its Huffman tables, no decode). Each access unit holds exactly one SCE (mono) or CPE (stereo), matching `esds`, with any permitted FIL elements, and ends exactly at `ID_END`. Its alignment bits must be zero and the walk must consume the access unit exactly. A FIL element is permitted with count 0, as strict `EXT_FILL_DATA` (type `0001`, a `0000` nibble, every byte 0xA5), or as `EXT_FILL` (type `0000`). The walk refuses PCE (its free-text comment), CCE, LFE, DSE, every other extension type and `gain_control_data_present`. `EXT_FILL` carries arbitrary bits: FFmpeg writes its version there, and the first access unit of `h264-aac.mp4` carries a FIL of count 14 holding `Lavc63.1.102`. With cleaning on, nonzero `EXT_FILL` payload bits are zeroed in place and every other bit must be unchanged. With cleaning off, admission is the same and the bits travel unchanged. Removing the C2PA box lets a creator re-edit Siluet's own output once M2 admits its audio; M1 refuses those clips because they carry audio.

**Shared readers.** Save and upload preparation share the top-level box walk and movie parser.

- [`readVideoFile`](../src/lib/server/services/video-media/verify-video.ts#L30) walks the top-level boxes under the caller’s profile, reads the `ftyp` and `moov` boxes, records the `mdat` payload spans, and checks C2PA placement. Gallery calls `verifyVideoFile` with its Save bounds.
- [`mp4-boxes.ts`](../src/lib/server/services/video-media/mp4-boxes.ts) defines the Save, input and cleaned-output box rules and the common box walker and field readers.
- [`parseMovie`](../src/lib/server/services/video-media/mp4.ts#L408) checks timing, sample placement, presentation and tracks. It returns the track tables and chunk spans used by the remux. Tests use [`inspectMovie`](../src/lib/server/services/video-media/mp4.ts#L398) to read the Save information directly.
- [`avc.ts`](../src/lib/server/services/video-media/avc.ts) reads AVC configuration and sequence parameters. [`aac.ts`](../src/lib/server/services/video-media/aac.ts) reads AAC configuration. [`refuseEbml`](../src/lib/server/services/video-media/container.ts#L25) handles MKV and WebM, and [`pictureFits`](../src/lib/server/services/video-media/limits.ts#L20) checks Save dimensions.

## (c) Staging, memory and disk

Before Uploads 2, image preparation read the body into memory under a 30 s preparation slot, up to 16 MiB ([preparation-bytes.ts](../src/lib/server/services/media-cleanup/preparation-bytes.ts)), behind the 32,000,000-byte staging listener. It sniffed JPEG, PNG and WebP only. The cleaned copy went to the 128 MiB image scratch pool, and dispatch buffered it in memory (32,000,000-byte quota) before streaming it in 64 KiB pulls ([preparation.ts:167](../src/lib/server/services/media-cleanup/preparation.ts), [stages.ts:72](../src/lib/server/services/media-staging/stages.ts), [transfer.ts:24](../src/lib/server/services/file-edit/transfer.ts)).

- **Routes.** W1 adds `POST /video/files/[draft]/audio`, and M1b adds `POST /video/files/[draft]/video`. The route fixes the kind before any body is read; the image route stays image-only. The shared stage-descriptor parser stays image-only for today's image-edit and video-frame callers ([request.ts:198](../src/lib/server/services/file-edit/request.ts), [video-frames.ts:163](../src/lib/server/services/file-edit/video-frames.ts)); audio and video stages get their own parser, and Review and Queue check each stage's kind and profile against the exact operation and slot. The hook extends `/image/files/`'s same-origin `Origin` and `sec-fetch-site` guard and its body-limit exemption to these POSTs ([hooks.server.ts:56-69](../src/hooks.server.ts)), with the kind's attached limit in place of 512 KiB. The image preview `GET /image/files/[draft]/[handle]` answers 404 for a stage whose MIME is not an image, because `openPreview` ([stages.ts:615](../src/lib/server/services/media-staging/stages.ts)) serves any staged kind. V1 adds no audio or video preview.
- **W1** stays on the in-memory path with these additions: the route's read limit (32,000,000 bytes for audio; images keep 16 MiB), a `RIFF`…`WAVE` sniff beside WebP's `RIFF`…`WEBP` that must match the route's kind, `audio/wav` in the stage descriptor, and audio refusal wording. A sniff that disagrees with the route is refused. Its 30 s preparation would outlast Bun's 10 s idle default, so the W1 route raises its request timeout as S2's does below (35 s, then 65 s once the body is received). Its copy, up to 32,000,000 bytes, stages in the image pool until S2; Review refuses one whose bytes sent would exceed 15,000,000.
- **S2** adds a streamed path for audio and video kinds:
  - **Receive.** The request carries upload activity's [staging draft and generation](SPEC-upload-activity.md#2-queue-when-ready) and must declare `Content-Length` no larger than the kind's attached limit, so the reservation and the browser's progress total are known. This rules out a streamed request body; the tab sends a `File` through XHR ([upload activity](SPEC-upload-activity.md)). The body streams to `<data>/scratch/source/<uuid>` (mode 0600, exclusive create) with a running SHA-256 and byte count, and the received length must equal the declared one. Receiving holds one per-installation receive permit, not the preparation slot; a busy permit gets the retryable busy answer before any body is read. Receiving stops when no bytes arrive for 30 s or after 5 minutes in all (loopback, at most 100,000,000 bytes). Bun closes a request idle for 10 s by default, and the Studio keeps that default for Gallery ([server-options.ts](../scripts/server-options.ts)), so this route alone calls `event.platform?.server.timeout(event.request, 35)` before reading, and once the body is fully received raises it to 65 s to cover the slot wait, preparation and a margin. `platform` is undefined under Vite dev and preview, which skip the call. adapter-bun passes Bun's own request when the origin needs no rewrite, which a test pins. A short, long, stalled, aborted or late body deletes the partial file, releases the permit and its reservation, and sends nothing.
  - **Prepare.** The received file then waits up to 30 s for the preparation slot, still holding the permit. Taking the slot releases the permit; if the slot stays taken, the file is refused as busy, deleted, and the permit released. Preparation keeps its 30 s deadline. It reads by position through 1 MiB I/O buffers. Inspection holds the `moov`, the expanded sample tables and two samples of at most 8 MiB each for comparison.
  - **Dispatch.** A streamed stage contributes 0 bytes to its head's reservation in upload activity's 32,000,000-byte dispatch buffer. A head with a buffered stage still joins the buffer queue, sized for its largest buffered stage; only a head whose files are all streamed is granted on its provider slot and submit gate alone. A claimed streamed stage stays on disk in the audio and video pool, exempt from idle expiry, across every attempt until the numbered transfer settles or is cancelled before grant, even if its initiating job stops while a viable waiter still needs it. At grant Siluet checks its file identity (device, inode, size) and SHA-256 in bounded chunks. Each attempt opens it with `O_NOFOLLOW`, checks its identity again and streams the same descriptor in 64 KiB pulls, hashing as it goes, with no whole-file buffer. A changed identity or digest at grant or before the first pull, or a SHA-256 that differs once the last byte is read, settles `stage-changed` and the job stops before submission ([amended upload activity](SPEC-upload-activity.md#8-amendments)). The final pull is held back until the digest matches, and a mismatch errors the body so the upload never completes.
  - **Listener limit.** On 2026-12-13 the owner approved raising the listener from 32,000,000 to 60,000,000 bytes for local MP4 uploads, conditional on both [D8 Linux qualification jobs](decisions.md#d8--linux-and-macos-only) passing on the exact M1b candidate. M2 keeps that limit. Keep image and WAV staging at 32,000,000 bytes, other routes at 512 KiB and the shared A/V pool at 256 MiB. A future increase to 100,000,000 bytes for Poyo.ai requires a separate decision.
- **Time limits.** The owner confirmed S2's three time limits on 2026-12-09: a stalled receive gives up after 30 s, a whole receive is capped at 5 minutes, and a received file waits at most 30 s for the preparation slot.
- **Disk budget.** From S2, audio and video stages reserve from their own 256 MiB pool, separate from the image pool. One preparation (source plus copy) and two staged clips fit within it. Admission also refuses when the volume's free space would fall below 512 MiB after the reservation. Both pools live under `<data>/scratch/` and share the one boot `reclaim()` under the installation lock ([runtime.ts:77](../src/lib/server/services/owner/runtime.ts)). Release claimed custody after the last dependent transfer settles. A still-attached stage keeps only its existing idle lease, subject to removal or sign-out.
- **Memory budget.** W1's in-memory path holds the whole file, so it gets a measured ceiling at its 32,000,000-byte cap. On S2's streamed path, peak RSS must stay flat as the payload grows at a fixed parser workload (table sizes and sample count). Measure each case in a fresh Bun process on [Linux x64 and arm64](decisions.md#d8--linux-and-macos-only).
  - WAV preparation at 8, 16 and 32,000,000 bytes attached, on W1's path and again on S2's;
  - MP4 preparation at 15, 30 and 60,000,000 bytes at a fixed sample count, and once with the maximum sample count, the largest tables and 8 MiB samples, measured in M1a and again with audio tables in M2;
  - the [D5 combined scenario](decisions.md#gallery-image-limits-g13b) with a 32,000,000-byte WAV preparation on W1's path; from S2, with the larger A/V preparation, a concurrent receive and a streamed dispatch beside the image dispatch buffers;
  - an A/V receive or dispatch during an image preparation.

  Keep existing ceilings. Set each new ceiling to 1.5 × the higher Linux peak, rounded up to 32 MiB. The combined case must stay within 2,464 MiB, and each preparation within 30 s. Exercise reservation failure and `ENOSPC` cleanup on both Linux architectures, with D9 Save staging on the same volume. Release repeats these checks and enforces the same ceilings on hosted Apple Silicon.
- **Browser progress.** Byte-level progress, its transport, the [Leg A phases](SPEC-upload-activity.md#leg-a-tab-to-server) and the Leg B upload ceiling belong to upload activity. This spec supplies the declared length. W1 depends on upload activity's Review when ready and retries, and on diagnostics' `upload.*` events. M1b also waits for the byte progress and the sized ceiling.

## (d) Per-operation enablement

Enable a local kind on one exact key only when every one of these holds:

- the provider documents the format for that input;
- its public-link class is verified in Siluet, except for the exact [G11d measured Flash qualification](SPEC-catalog-engine.md#g11d--seedance-25-flash-measured-local-source-edit);
- its upload route is named;
- the operation's limits are encoded in its input profile;
- the operation passes D4 and D6 as it does today.

Review keeps the operation's quote, disclosures and acceptance, with the Save limit for its input path. M1b and M2 bind a 15 s Siluet Save limit to the measured local source. Review identifies any AAC-LC track and explains that ToAPIs receives it even when Generate audio is off. The 30 s provider limit applies only to standard Seedance 2.5 edits from public links. For a local file, the link-specific sentences, including the [Seedance edit](SPEC-seedance-video-edit.md#review-and-consent)'s URL disclosure and acceptance clause, give way to separate local-file statements with no privacy notice ([Provider privacy notices](decisions.md#provider-privacy-notices)), plus upload activity's [retry statement](SPEC-upload-activity.md#what-a-retry-means). The public-URL text and its contract are unchanged:

- Review states for each distinct file whether Queue will use a stored copy, share an upload in progress, or upload the prepared WAV or MP4 to the selected provider. The status label is display-only. The signed plan binds the assigned copy number and transfer authorization.
- Review states the measured duration and size, the frame size and codec for an MP4 or the sample rate, bit depth and channels for a WAV, and the preparation mode.

Spending is unchanged: Seedance 2.5 edit keeps its video-input rate and unknown-total consent, Mini keeps G11c's, and the ToAPIs upload cost stays unknown with consent. The [attachment pricing](SPEC-poyo-attachment-pricing.md) rules apply on Poyo.ai.

A measured file outside the profile refuses Review. Because Review states measured facts, a local WAV or MP4 still being prepared offers Review when ready ([upload activity](SPEC-upload-activity.md#2-queue-when-ready)). The measured facts, the profile version and the upload route are signed disclosure statements, so they enter the [acceptance terms](SPEC-upload-activity.md#acceptance-terms) under category 5; the measured size enters only there, and the raw per-slot digest, size and MIME fields stay omitted as separate inputs. The final token binds each file slot to its stage identity and digest, as Review does today, and Queue's request signature covers the stage and its profile.

Queue transfers newly needed files in input order and fills each reviewed slot from its assigned copy before one submission. The [D2 batch rules](SPEC-upload-activity.md#open-batches-and-hosted-copies) govern sharing and replacement, and [upload activity](SPEC-upload-activity.md#retries) governs retry and classification. A confirmed receipt goes through [`storedUpload`](../src/lib/server/providers/file-upload.ts). A receipt without a file ID is uncertain. A stored receipt settles `unusable` if its URL fails the public HTTPS checks, exceeds 2,048 UTF-8 bytes, has expired or collides with a different input, or if its MIME or size mismatches. At handoff recheck assigned copy deadlines and revalidate the filled body against the reviewed request. When ToAPIs confirms a refusal of a local input, Jobs says it refused the uploaded input before creating a task and points to the limits shown at Review. On M1b and M2, `invalid_private_assets` names the uploaded clip. On W1, Mini's confirmed refusal names the image or uploaded audio, since it may concern either ([`mediaRejection`](../src/lib/server/services/jobs/message.ts)).

**Fixtures (fresh, in CI, no network).**

- **WAV.** Synthetic PCM generated in the test, at 16 and 24 bits, mono and stereo, at the 2 s and 15 s bounds, including an odd-sized `data`. Plant markers in every removable chunk and in an unknown chunk. Make refusal fixtures for each refused shape, including each `fmt ` size, a wrong mask or GUID, a nonzero `data` pad, `plst`, `wavl` and `slnt`.
- **MP4 structure.** Derive from the committed `tests/fixtures/video/h264-aac.mp4` with [mp4-boxes.ts](../tests/fixtures/video/mp4-boxes.ts) for parser, refusal and M2 cases. Plant markers in `udta`, `meta`, `hdlr`, `compressorname`, dates, an x264 SEI, unreferenced `mdat` bytes and a C2PA box, and run ExifTool as the oracle. Plant one refusal per admission rule: each refused NAL and SEI type, a mixed SEI, a bad length prefix, a mismatched in-band SPS or PPS, a filler NAL with other bytes, a trailing `avcC` byte, an extra `esds` descriptor, a padded fixed-layout box, trailing bytes after the last entry of each retained sample table (`stss`, `sdtp`, `sgpd`, `sbgp`), a foreign compatible brand, `elng`, `stz2`, another sample group, a second C2PA carrier, a leading empty edit, an over-long media timeline trimmed by a short edit, and a sample count over the limit. Cover SEI removal from a uniform `stsz`, from multi-sample chunks, and with both `stco` and `co64`.
- **AAC (M2).** Planted-byte refusals for PCE, CCE, LFE, DSE, `gain_control_data_present`, each other extension type, a malformed `EXT_FILL_DATA`, nonzero alignment bits, bytes after `ID_END` and an over-long audio timeline trimmed by an edit; acceptance of count-0 FIL and strict `EXT_FILL_DATA`; and the fixture's `Lavc` fill zeroed with every other bit unchanged.
- **M1 clip.** The positive M1a and journey fixture is a new decodable video-only H.264 clip inside the whole M1 profile: 4–15 s, 24–60 fps, and a frame of at least 407,696 px (for example 854 × 480). Author it once, and record the tool and command in its test file as test-only provenance.
- **Per route,** under upload activity's retry classification:
  - upload acceptance;
  - cleaning off, which sends the attached bytes unchanged;
  - an out-of-profile file, which sends zero bytes;
  - confirmed upload rejection (ToAPIs 400; Poyo.ai 400 and 413), each in a valid validation envelope;
  - uncertain upload (timeout, 5xx, contradictory receipt);
  - a receipt without a file ID (uncertain), and a stored but unusable one (MIME or size mismatch, a URL that is not HTTPS, carries credentials or a port, names a non-public host or exceeds 2,048 bytes, an expired receipt, a URL colliding with another slot's);
  - a route-kind and sniff mismatch, and the image preview's 404 for an audio or video stage;
  - from S2: a receive that pauses 25 s and completes, and one that stalls past 30 s and releases its permit and reservation; a busy slot followed by a preparation that together run past 35 s and still answer; a dispatcher fixture with synthetic stages, one buffered image and one streamed WAV in a single job, whose head joins the buffer queue for the image alone; and from M1b, a 50,000,000-byte clip that waits in line, is granted with no dispatch-buffer reservation beside an image job, and settles `stage-changed` when its stage is altered between attempts;
  - confirmed submit failure (`invalid_private_assets`);
  - uncertain submission with a matching and a mismatched lookup;
  - a crash between the confirmed upload and the submission, with zero submissions and zero status reads;
  - throttling;
  - expiry;
  - failed download, then Retry download;
  - replay across restart;
  - zero bytes on each refusal, stale consent, a changed setting or an unsafe destination;
  - a built-app journey to verified Save and offline reopen.

## (e) Credentials, media access, retention and redaction

- **Credentials.** Upload and submission use the reviewed model key revision. The key goes only to the named API host, over the pinned public address, HTTPS, with no redirects or proxy ([file-post.ts](../src/lib/server/providers/file-post.ts)). Siluet never asks for a ToAPIs System Access Token.
- **Media access.** Sources and copies stay private to owner, session and draft (0600, inside the private data folder). The browser receives only the descriptor and measured facts. V1 offers no audio or video preview. Originals are released after preparation, and copies follow the [scratch rules](SPEC-provider-media-cleanup.md#tools-and-release-checks).
- **Retention.** Keep usable hosted URLs in server memory under the [open-batch and live-claim rules](SPEC-upload-activity.md#open-batches-and-hosted-copies) and leave only redacted copy history after restart. Provider retention reaches Review through upload activity's retry statement.
- **Redaction.** `upload.*` events, the log view and the support report follow [diagnostics](SPEC-diagnostics.md#upload-events), as amended for these MIME types and the two ToAPIs upload endpoints. Events carry only its registered keys and no media duration. Job rows add only [upload activity's records](SPEC-upload-activity.md#7-credentials-media-access-retention-and-redaction), and nothing reaches browser storage beyond what it allows today. None of them carry file names or paths, metadata values, chunk or sample bytes, upload IDs, hosted URLs, signed queries or raw provider messages.

## (f) Slices and acceptance

1. **W1 · local WAV on ToAPIs Seedance 2 Mini image+audio (smallest end-to-end).** It needs upload activity's Review when ready and retries, and diagnostics' `upload.*` events. The audio slot takes a public link or a local WAV. Siluet stages the WAV through `POST /video/files/[draft]/audio` on today's in-memory path with W1's additions, uploads it to `/v1/uploads/audios` as `reference.wav` (`audio/wav`), and sends G11c's exact body with the returned URL. The receipt's MIME must be `audio/wav`, as the [upload pricing check](decisions.md#upload-pricing-check) observed, and its size must match. *Accept when:*
   - (a) holds for all WAV fixtures, with zero uploads on each refusal;
   - the golden body equals G11c's, with one upload and one model POST on first use. Give the WAV receipt no expiry field. On the unchanged open batch past the former 60-minute cutoff, a second job with fresh Review and consent uses the same WAV receipt and sends one new model POST and zero upload POSTs;
   - every listed fixture passes;
   - Chromium and Firefox complete the journey through Save and offline reopen, once with the WAV ready at Review and once with it still pending, through Review when ready;
   - WAV preparation peak RSS and the D5 combined case with a 32,000,000-byte WAV preparation are measured on both Linux architectures and stay within their ceilings.
2. **S2 · streamed staging and dispatch.** Implement (c). WAV moves onto it with identical staged bytes. *Accept when:*
   - WAV peak RSS stays flat as the payload grows on the streamed path, and the shared receive and dispatch stay within their ceilings;
   - the pool, free-space, receive-permit, length and receive-timeout refusals send zero bytes and leave no partial file;
   - interruption and restart reclaim everything;
   - the combined budget holds on both Linux architectures.
3. **M1a · MP4 remux library.** Implement (b) without AAC: inspect, remux, verify, and refactor the reuse map. *Accept when:*
   - every Save test and the D11 release clips still pass `verifyVideoFile`;
   - removal markers are absent under ExifTool;
   - sample comparison and refusal fixtures pass;
   - the MP4 memory cases are recorded within their ceilings.
4. **M1b · local MP4 source on ToAPIs Seedance 2.5 edit (video-only).** Use `/v1/uploads/videos` with the `source.mp4` (`video/mp4`) role `reference_video`, through `POST /video/files/[draft]/video`. The receipt's MIME must be `video/mp4`, as the [upload pricing check](decisions.md#upload-pricing-check) observed, and its size must match. This needs S2, M1a and upload activity's receipt checks and progress. *Accept when:*
   - 3.9 s and 15.1 s clips and a frame under 407,696 px are refused before transfer;
   - a 15 s local source edit saves under its separate 15 s limit;
   - every listed fixture and the journey pass. With an MP4 receipt without expiry, retire the copy when ToAPIs confirms `reference_media_unreadable` for the sole source. Within the open batch, a fresh Review identifies the replacement and requires consent to the unknown upload cost. One replacement uploads after consent. A stream tampered with during a replacement fails before model submission.
5. **M2 · Optional AAC-LC audio track** in the Standard Seedance 2.5 local MP4 edit only. Apply the AAC walk and repeat the MP4 memory cases with audio tables. Admission requires passing [D8 qualification](decisions.md#d8--linux-and-macos-only) on Linux x64 and arm64 for the exact M2 candidate.
6. **M3 · local MP4 on Seedance 2 Mini video references** (1–3, total ≤ 15 s), with ordered distinct files and one model POST per job. Test replacing one copy after its explicit provider expiry while another eligible input keeps its original copy.

**M3 qualification.** Scope the new path to ToAPIs `seedance-2-mini`, `video-reference-to-video`. Keep it disabled in production until qualification and the local MP4 prerequisites pass. Preserve the [G11c public-link path](SPEC-catalog-engine.md#video-save-limits) and its replay terms. Choose either links or files for the whole reference group. Combining them would prevent Siluet from measuring the total. The [Seedance 2 guide](https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation.md) (`8159090d1eb1`, lines 141–163 and 279) names Mini, permits 2–15 s per video and recommends a total of at most 15 s. Enforce that total for local references.

- Accept one to three ordered MP4 slots. Apply the M2 profile with a 2 s lower bound on presented video duration, video media duration (`stts`) and movie duration (`mvhd`) for Mini only. Keep the 4 s minimum on standard edits. Bind the input profile at staging and recheck it at Review and Queue. For each slot, count the longest of those three durations and, when there is audio, its presented duration and its full `stts` duration. For this aggregate only, deduct one leading 1,024-sample AAC unit from audio media duration only when the parser verifies D6’s exact `primingExcluded` exception. Otherwise deduct nothing. The M2 per-file tolerance is not a deduction from the group total. Sum those maxima as exact rationals before any transfer. Show and sign the counted duration if it differs from playback time. A short edit must not hide a longer uploaded timeline. Count a repeat in every position and transfer each distinct file once. Reject a total over 15 s even if the displayed durations round down.
- Use the existing staging route, streamed upload, receipt checks, signed per-file disclosures, upload-cost consent and Review when ready. Keep G11c’s generation options, selected duration and ratio, video-input rate, unknown total, numbering caveat, unknown acceptance of repeat URLs, source soundtrack warning, business-ID recovery and 15 s Save limit. Omit link-only advice. Retain the submitted slot count and static terms. Keep file details, measured facts, links and hosts out of durable history. Use “Video reference” or numbered labels as on G11c.
- Bind every ordered assignment to its slot. Fill only `video_with_roles` with `reference_video` entries and revalidate the complete body before one model POST. A confirmed asset refusal names the uploaded video references. Never infer which copy failed from an ambiguous refusal. When one receipt expires, require fresh Review and consent for that replacement and reuse every still-eligible copy. Refuse a replacement that returns the retired copy’s URL. Compare in memory within the batch.
- Prove short edits on either track cannot conceal a total over 15 s, including 8 kHz audio trimmed to two seconds from fifteen alongside a two-second clip. Check 1, 2 and 3 slots, repetition and reordering, exact 2 s and 15 s boundaries and a total one tick of the last clip’s presentation timescale over. Verify both cleaning settings, delayed staging, stale consent, replacement, replay, redaction, automatic Save, restart and offline download on the isolated fixture. Synthetic receipts do not establish that Mini accepts uploaded links. Leave the production listener unchanged.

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
  - reuse an upload across batches, credential revisions or restarts;
  - transcode.

## Open questions

1. *Settled 2026-12-09, no change on Bun 1.4.5:* the image staging route reads the whole body before it prepares the file, and a bare `Bun.serve` with the Studio's default options that had read a 16 MB body and then worked for 32 s still answered 200 ([tasks](../tasks/todo.md#v010-the-complete-feature-set)). S2's raised timeout is still needed, because it allows a receive to pause for up to 30 s, and W1 keeps its own as a safeguard.
2. Whether ToAPIs accepts 24-bit or extensible WAV, or a 60 fps source, is unverified. A paid generation would prove only one combination, so none is proposed.

## Out of scope (deferred)

- MKV, MOV, HEVC and WebM inputs: no Queue-eligible operation needs them first.
- Audio and video previews in Review: they need a streamed preview read budget.
- MP3 and M4A cleaners: WAV comes first.
- Poyo.ai routes: they wait on their public-link classes.
