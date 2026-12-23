import type { Plugin } from "vite";

/**
 * The client's JavaScript and CSS budget. Recorded on 2026-11-26 at 442,350 bytes, before any
 * page imports the derived catalog rows (`poyo-rows.json`, about 179 KB). A slice that ships
 * them to the browser raises this number on purpose, with its measured size. The picker ships
 * only their projection (`poyo-picker.json`, about 26 KB): 473,118 bytes on 2026-11-27. After the
 * `ec73207` re-pin added nine picker rows (`poyo-picker.json` now about 27 KB), the client
 * measured 474,600 bytes the same day. With the derived text-to-image composer and its queue rows
 * (`poyo-queue.json`, about 13 KB) it measured 511,123 bytes on 2026-11-27, and 518,167 bytes on
 * 2026-11-28 with the ToAPIs inventory in Settings and Review. G5's edit rows (`poyo-queue.json`
 * about 30 KB, with gpt-image-2 and 18 edit keys) and the edit draft measured 535,449 bytes the
 * same day, with derived edits that queue public URLs 536,093 bytes, and with the edit composer
 * (operations, reference slots and the bound edit wording) 541,458 bytes, so the budget rose to the
 * next KiB. One reference-slot list for both edit composers and a projection without the schema
 * digests and order quotes only the deriver reads (`poyo-queue.json` about 24 KB) brought it to
 * 535,245 bytes on 2026-11-28. `queue-schemas.json` stays server-only. G6's closed-absent
 * composer and Review (the D4 acknowledgement, Model default, resets with their announcement, the
 * custom-size input, the billed tier and the combination matcher) measured 542,838 bytes on
 * 2026-11-29, so the budget rose to the next KiB above it. Its 25 closed-absent queue rows
 * (`poyo-queue.json` about 47 KB) measured 564,147 bytes the same day, and the budget rose again;
 * bria-rmbg-3.0's background removal measured 564,738 bytes, and it rose to the next KiB. The
 * custom-size class (each released range in `poyo-queue.json`, about 50 KB, and the composer's
 * range check) measured 566,906 bytes. The council's composer fixes (cascading resets and the
 * custom-size choice) brought it to 567,437 bytes, and it rose to 557 KiB, the next KiB at least
 * 2 KiB above it. G7's derived text-to-video composer, its Review wording and acknowledgement, and
 * the nine text-to-video queue rows it reads (`poyo-video-queue.json`, about 13 KB) measured
 * 591,597 bytes on 2026-11-29, and the budget rose to 580 KiB, the next KiB at least 2 KiB above
 * it. Qualifying boolean and optional seed queues 28 text-to-video rows (`poyo-video-queue.json`
 * about 49 KB, most of it their offered and held frame cells, which the composer reads; the
 * contract digests, Save limits and D4 states in it are what the server reads). The client measured
 * 625,484 bytes the same day, and the budget rose to 613 KiB. Free text on wan2.5-text-to-video,
 * its 29th row, measured 626,812 bytes, under 2 KiB below it, so the budget rose to 615 KiB.
 * The browser then stopped shipping what only the server reads of those rows: their held cells,
 * Save limits, D4 states, fixed values, rate keys and contract digests now stay in the server-only
 * `providers/poyo/video-queue.json`, and `poyo-video-queue.json` (about 30 KB) keeps what the
 * composer reads. With the council's composer fixes the client measured 608,797 bytes on
 * 2026-11-30, and the budget fell to 597 KiB, the next KiB at least 2 KiB above it. On the merged
 * G7, whose composer projection holds 25 rows, G7b's published prices (the price-table decoder and
 * lookup, the browser's offline quote of the built body, and the two image table rows' price
 * bindings in `poyo-queue.json`) measured 608,047 bytes the same day, 3,281 bytes under it, so the
 * budget stayed. Rebased on the dependency updates of #94–#96 (Svelte, SvelteKit, Vite and Ark UI
 * patch releases), the same client measured 609,288 bytes, 2,040 bytes under it. G7b ships nothing
 * the browser leaves unread, so the budget rose to 598 KiB. Rebased on that, G6b's second-role
 * composer (a source group and a guide group, role names on every slot, the hosted preview by role
 * and the upload-limit check) and its guide rows measured 617,394 bytes on 2026-11-30. What only
 * the server reads of the image rows is a projection change of its own, so the budget rose to
 * 605 KiB, the next KiB at least 2 KiB above it. Verifying `ideogram-v4.6-edit` adds its entry to
 * `derived-verified.ts`, which Review reads to name the verified model, and the client measured
 * 617,632 bytes, 1,888 bytes under it, so the budget rose to 606 KiB. G7c's maximum and reference
 * tables (their decoders, the billed-tier evaluator the offline quote and Review's tier sentences
 * share, and the estimator's maximum) measured 621,292 bytes on 2026-11-30. Each is read in the
 * browser, and what only the server reads of the image rows stays its own projection change, so
 * the budget rose to 609 KiB, the next KiB at least 2 KiB above it. Binding every queued
 * operation (scoped rate keys, 16 price bindings and 8 billed tiers in `poyo-queue.json`, all read
 * by the browser's offline quote and Review's tier sentence) measured 623,420 bytes the same day,
 * and the budget rose to 611 KiB. Review's and Jobs' "at most" lines and the reserve sentence
 * measured 624,190 bytes, 1,474 bytes under it, so the budget rose to 612 KiB. These three raises
 * are a recorded exception to the policy below: the image rows' `contract` digests (about 4.8 KB)
 * still ship unread, and moving them to a server-only projection, as G7 did for video, is the
 * follow-up that lowers this budget again. Rebased on that, G13b's size-based image download
 * admission, which the Gallery pages and `private-media.ts` read, measured 624,548 bytes on
 * 2026-11-30, 2,140 bytes under it, so the budget stayed. Review's 8K statement on Kling Image
 * 4.0's rows, which reads the row's Gallery profile in the browser, measured 625,475 bytes the same
 * day, 1,213 bytes under it. Dropping the profiles' fields the browser never reads would save about
 * 330 bytes, still under 2 KiB, and the unread `contract` digests stay the exception's follow-up,
 * so the budget rose to 613 KiB. Offering kling-4.0-image's 8K on its two queue rows measured
 * 625,485 bytes, 2,227 bytes under it, so the budget stayed. G8's H3 Max frames (two composer rows
 * with their slots, the composer's operation choice and frame fields, and the frame checks the
 * browser shares with the server) measured 630,012 bytes on 2026-12-01. Their slots' role quotes,
 * which only the server reads, left the composer rows (629,865 bytes), and the frame role notes
 * stay out of the browser in their own module. Nothing else G8 ships is unread, and the image
 * rows' `contract` digests stay the exception's follow-up, so the budget rose to 618 KiB. The six
 * input-following frame rows without a ratio (their composer rows, the optional prompt and the
 * fixed frame fields the browser leaves out of its cells) measured 633,021 bytes the same day.
 * Each byte they add is read by the composer, so the budget rose to 621 KiB. The 21
 * input-following frame rows with a ratio measured 653,963 bytes the same day: about 27 KB of
 * composer rows, mostly their offered cells and fields, every byte of which the composer reads, so
 * the budget rose to 641 KiB. The seven explicit-ratio frame rows, whose composer reads their
 * text cells narrowed per operation, measured 661,186 bytes the same day, so it rose to 648 KiB.
 * The frame rows' composer slots then kept only their roles, since the browser reads no wire or
 * index (the server builds the body from its own rows), and each row says whether it follows its
 * starting frame, which the framing note reads: 660,252 bytes, and the budget fell to 647 KiB.
 * G8c's local frames (the Video page's file slots with their limit sentences and refusals, its
 * upload-aware Review and consent, the frame shape refusal, the 413 advice by quoted cap, the
 * frame role names and the local-copy code the Video page now shares with the Image page) measured
 * 670,657 bytes on 2026-12-02 with its review fixes, 8,129 bytes over it. Every byte they add is
 * read by the composer or Review, and the image rows' `contract` digests stay the exception's
 * follow-up, so the budget rose to 657 KiB. G13e's Jobs copy for status-check cycles (the pause
 * line with its resume time, the end notes naming each provider's retention, the button-named hold
 * line and the reload on the next span's start) measured 671,318 bytes on 2026-12-02, 1,450 bytes
 * under it. The page reads every byte it adds, and the `contract` digests stay the exception's
 * follow-up, so the budget rose to 658 KiB. G16 then took that follow-up: the image rows'
 * `contract` digests moved to the server-only `providers/poyo/image-contracts.json`, which ends
 * the exception. The client measured 666,606 bytes on 2026-12-03, and the budget fell to 653 KiB,
 * the next KiB at least 2 KiB above it. G16's largest-output defaults and Kling 4.0's verified
 * map measured 666,665 bytes, under 2 KiB below it, so Review stopped bundling the Gallery
 * profiles' bounds it never reads and now reads only their stated pixels: 666,418 bytes, 2,254
 * under it, and the budget stayed. Its video starts measured 666,441 bytes. Its fallbacks to the
 * nearest tier (the composers' tier ranking, which they read on every reset) measured 667,409
 * bytes, 1,263 under it. Nothing unread was left to trim, so the budget rose to 654 KiB.
 * G15's staged shape (each local copy's oriented size, read to preselect the closest ratio)
 * measured 667,754 bytes on 2026-12-03, 1,942 under it. The composer rows' `basis` and `rateKey`
 * (read by the estimate) and `d4` (read by Review) stay, and the budget rose to 655 KiB.
 * Its `follows` marks measured 667,829 bytes. Its matcher (the closest offered ratio, both
 * composers' filters and the re-ranking after a choice, which the composers run on every choice)
 * measured 670,581 bytes, 139 under it. Nothing it adds is unread, so the budget rose to 657 KiB.
 * Its image composer (the follower that matches reference 1, keeps a chosen size and offers
 * Match, with its wording and the remembered source) measured 675,318 bytes, 2,550 over it. The
 * composer reads every byte it adds, so the budget rose to 662 KiB.
 * Its video composer (the starting frame's input and the same follower on frame rows) measured
 * 676,828 bytes, 1,060 under it. The composer reads every byte it adds, so the budget rose to
 * 663 KiB. The image rows' `formats`, `gallery` and `expected` still shipped unread: Review takes
 * the format from the sent field and the Gallery statement from the stated pixels. Leaving them
 * out of `poyo-queue.json` (about 2.2 KB; the contract digests still cover them) measured 674,949
 * bytes, and the budget fell to 662 KiB, the next KiB at least 2 KiB above it. With its review
 * fixes G15 measured 675,647 bytes on 2026-12-03, 2,241 under it.
 * G8b's typed references and their Review-only picker sentences measured 675,724 bytes. Its H3
 * Max reference row (the composer's offered count, order and prompt hint; the wire, documented
 * maximum and unknown-price reason stay on the server), the ordered reference fields with their
 * add, move and remove controls, and the Review's reference list and price line measured 682,191
 * bytes on 2026-12-03, 4,303 over it. Every field each projection row ships has a browser reader,
 * so nothing was left to trim, and the budget rose to 669 KiB. Its five declared and
 * open-absent reference rows (Grok, Happy Horse and 1.1, Seedance 2 Fast and Wan 2.7: their
 * composer rows, offered cells and hints) measured 687,769 bytes the same day, 2,713 over it. The
 * composer reads every field they ship, so the budget rose to 674 KiB. Its four closed-absent
 * reference rows (Gemini Omni 1.1 and 1.2 Flash, Kling 4.0 Flash and Seedance 2.5 Flash) measured
 * 690,992 bytes, 816 over it; the composer reads every field they ship, so it rose to 677 KiB.
 * Its review fixes leave `references.order` out of the four reference rows without a hint (Gemini
 * Omni 1.1 and 1.2 Flash, Happy Horse 1.1 and Wan 2.7), since the composer reads it only beside a
 * hint: 690,925 bytes on 2026-12-03, 2,323 under it, so the budget stayed. With the reference
 * help named by each link and the Review button, and one shared list of reference operations, it
 * measured 691,074 bytes the same day, 2,174 under it.
 * The client trim then stopped shipping what the browser never reads. `poyo-formats.json` kept
 * only Seedream 5.5's row, the one its browser caller (`seedream.ts`) reads, of 82: 687,222 bytes
 * on 2026-12-04, and the budget fell to 674 KiB, the next KiB at least 2 KiB above it.
 * `poyo-video-queue.json` then stated each repeated value once (`projection-tables.ts`): its
 * cells, fields, prompts, references and frame roles in tables, and Poyo.ai's provider, route and
 * the empty combinations in `shared` (about 32 KB, was 73 KB). With the reader that expands them,
 * the client measured 653,080 bytes the same day, and the budget fell to 640 KiB.
 * `poyo-queue.json`, which the server reads too, did the same: its fields, combinations, D4
 * states, prompts, references, prices and bases in tables, and Poyo.ai's provider, route and the
 * one-image count in `shared` (about 26 KB, was 47 KB). The client measured 635,286 bytes, and the
 * budget fell to 623 KiB. `poyo-picker.json` then tabled its reasons and operation lists (about
 * 16 KB, was 32 KB): 619,912 bytes the same day, and the budget fell to 608 KiB. A new browser
 * projection uses the same format from its first commit.
 * G10a's ToAPIs picker rows (38 Review-only image IDs, with their provider and media shared and
 * their operations and reasons tabled, about 2.9 KB), Poyo.ai's picker stating its provider once,
 * and one picker group set per provider measured 624,144 bytes on 2026-12-04, 1,552 over it. The
 * picker reads each field the rows ship (provider and media group them, and Review-only names the
 * operations and the reason), so nothing was left to trim, and the budget rose to 612 KiB.
 * G10a's fields left out by mode (the shared draft logic that omits, restores and announces a
 * field a mode refuses outright, and the typed W:H ratio check) measured 626,183 bytes the same
 * day, 505 under it. The composer runs every line of it on each choice, and ToAPIs' rows and
 * descriptors stay on the server, so nothing was left to trim, and the budget rose to 614 KiB.
 * The 32 compact ToAPIs composer rows, controls and provider review paths measured 645,763
 * bytes on 2026-12-05. Schema and contract data stay server-side; this allows 633 KiB.
 * G10b adds 32 reference-edit rows. The compact projection shares fields and page evidence
 * across text and edits, tables reference limits, and keeps unread page URLs in the descriptors.
 * The 40 client JS/CSS assets measured 660,554 bytes (223,791 bytes summed after gzip) on
 * 2026-12-05, so the budget rose to 648 KiB. After integrating #115, the same 40 assets measured
 * 660,540 bytes. The review corrections added the Seedream framing and keyboard behavior,
 * Gemini’s grounding billing terms and provider-specific upload refusal copy. They measured
 * 661,900 bytes (224,185 bytes summed after gzip). The browser reads the grounding terms without
 * the page quotes or source records. The budget rose to 649 KiB.
 * The Mini HTTPS frame composer measured 665,098 bytes at this guard on 2026-12-06; its 40
 * emitted JS/CSS assets totalled 665,986 bytes (224,012 after gzip). Offline image quotes
 * exclude the video claim's role parser, and Mini's full tier/ratio cells stay on the server.
 * The client keeps the role fields, validation, hints and consent. The budget rose to 653 KiB.
 * With optional seed and watermark on Mini text-to-video, the build measured 666,364 bytes on
 * 2026-12-07, leaving 2,308 bytes under the existing budget.
 * The H3 Max widescreen integration measured 667,222 bytes of emitted JS/CSS on 2026-12-07.
 * Writing offered Poyo video cells as ordered values under shared field names brought that to
 * 659,478 bytes, leaving 9,194 bytes at 653 KiB. Expanded rows and server contracts are unchanged.
 * Rebased on G11c's Mini image-and-audio composer (664,316 bytes), G8d's H3 Max local reference
 * slots, file preparation, Match and the two acceptances measured 668,601 bytes on 2026-12-07,
 * 71 bytes under 653 KiB. Its client holds no server-only text to trim, so the budget rose to
 * 655 KiB.
 * Ordered image sets (Gallery's position list with each gap's reason, the "k of N" badge, Jobs'
 * outcomes by position and Retry missing positions) measured 671,394 bytes on 2026-12-08, 674
 * over it. Each byte they add is read on those pages, so the budget rose to 658 KiB. The council's
 * fixes (the selected member's details, Remove naming only saved members and Jobs showing a queued
 * Retry missing positions) measured 672,287 bytes the same day, 1,505 under it; those pages read
 * every byte, so the budget rose to 659 KiB. Those fixes as committed measured 673,214 bytes,
 * 1,602 under it, with nothing the browser never reads left to trim, so the budget rose to 660 KiB.
 * Ideogram 4.6's Images (the spec's Ark UI number input, which brings Zag's number input and its
 * locale-aware number parsing, about 31.6 KB; the Review set lines, the count-aware estimate and
 * the two rows' count bindings, about 3.7 KB) measured 708,574 bytes on 2026-12-08, rebased on
 * those fixes as merged (#146). The browser reads all of it, so the budget rose to 694 KiB, 2,082
 * bytes above it. The round-1 fixes (each image's documented size in Review, the per-attempt
 * transfer bound) measured 709,163 bytes, 1,493 under it; Review reads every byte, so the budget
 * rose to 695 KiB. Round 2 (each preset's documented pixels in Review, a typed comma as the
 * Images decimal point, the model's own Images maximum in the estimate) measured 710,207 bytes,
 * 1,473 under it; the browser reads all of it, so the budget rose to 696 KiB. S2's Images on six
 * more rows (their fields and count bindings in `poyo-queue.json`, Flux 3 Klein's documented
 * sizes, the count-only binding in the estimate and Review's reference charge beside N images)
 * measured 712,012 bytes, 692 under it. The composer, the offline quote and Review read every
 * byte, so the budget rose to 698 KiB. S4's Images on six GPT rows measured 712,693 bytes.
 * S3's Images on Kling Image 4.0 text and edit (their fields and count bindings in
 * `poyo-queue.json`, each tier's documented example size and the 8K bound in Review) brought it
 * to 713,137 bytes, 1,615 under it. Review and the offline quote read every byte, so the budget
 * rose to 699 KiB. S5's Images on six Seedream 4, 4.5 and 5.0 Lite rows (their Images fields in
 * `poyo-queue.json`, Seedream 4's references-plus-images total in the composer and
 * Review, and each image's tier or ratio in Review), rebased on S3, measured 714,809 bytes,
 * 967 under it. The composer and Review read every byte, so the budget rose to 701 KiB. The
 * text frame bounds and model-page notes (five more video queue rows: Kling 2.5 Turbo Pro, Kling
 * 2.6, Runway Gen-4.5, Seedance 1.0 Pro and Wan 2.6, with their fields, offered cells and prompt
 * limits in `poyo-video-queue.json`, and the picker's one-output reason), rebased on S5, measured
 * 716,019 bytes on 2026-12-08, 1,805 under it. The vendor quotes stay server-side, and the
 * composer and picker read every byte, so the budget rose to 702 KiB. Rebased on S6's and S7's
 * Images (Kling O1 and O3, Wan 2.7 Image and Pro), whose count fields and Review lines the
 * composer and Review read, the same build measured 716,889 bytes, 1,959 under it. Nothing the
 * browser never reads was left to trim, so the budget rose to 703 KiB.
 * G11a's three ToAPIs Seedance text-to-video rows (their composer rows, frame cells, count-note
 * disclosure and the Ext wire's labels, all read by the composer and Review), rebased on the
 * Poyo.ai video frame evidence, measured 717,873 bytes, 1,999 under it, so the budget rose to
 * 704 KiB. S9's Kling Image 4.0 series measured 718,623 bytes on 2026-12-08, 2,273 under it. Its
 * council fixes (the series' reference bounds in `poyo-queue.json`, which the composer's shape
 * check and Review read; one PNG expected-type statement; the delivery note beside a known quote
 * only; the link disclosure only with references; and the edit placeholder) measured 719,245
 * bytes, 1,651 under it. The composer and Review read every byte they add, and nothing the
 * browser never reads was left to trim, so the budget rose to 705 KiB. Seedream 5.0 Pro's text
 * and edit, Wan 3.0's adaptive frames and its two reference rows (their composer rows and
 * offered cells; the vendor quotes stay server-side), with the reference rows' 1080p cells held
 * in their own offered-cell table of ten where they had shared the text rows' fifteen, measured
 * 720,595 bytes on 2026-12-08 on S9, 1,325 under it. The composer reads every cell, so the budget
 * rose to 706 KiB. ToAPIs Wan 3.0 and Prime text-to-video (two composer rows on the `ratio` wire,
 * their held 1080p cells with the reasons the composer shows, and the provider-named seed hint)
 * measured 721,875 bytes on 2026-12-09, 1,069 under it. The composer reads every byte they add,
 * so the budget rose to 707 KiB. The ToAPIs docs re-pin of 2026-12-09 moved Gemini grounding's
 * rate to each public model guide: Review now reads a per-model rate map and states that the
 * preview ID has no published rate. Shipped with the evidence, that measured 722,249 bytes, 1,719
 * under it. The evidence then moved to the server-only `providers/toapis/grounding-evidence.ts`,
 * leaving the browser the deposit count and the rate map (`pricing/toapis-grounding-rate.ts`):
 * 722,066 bytes, 1,902 under it. Review reads every byte that remains, so the budget rose to
 * 708 KiB.
 * With ToAPIs' larger image counts (#178) the client measured 721,806 bytes on 2026-12-10, 3,186
 * under it. The five browser projections then wrote each row as an array of its columns
 * (`projection-tables.ts`), each key's operation in a table: the client measured 697,312 bytes the
 * same day, 27,680 under it. The budget stays, as headroom for the slices waiting to merge.
 * On fefc3c7 the client measured 707,745 bytes on 2026-12-10, 17,247 under it. The Video page's
 * bare `studioButton()` calls, which Panda's transform leaves to the runtime, then became their
 * class, so no page bundles Panda's recipe runtime and helpers (a build that does now fails), and
 * the released models' offline quote in Review read the feeds the server had already decoded, as
 * the derived offline quote does, so the browser no longer ships the feed decoders: 693,556 bytes,
 * 31,436 under it. The budget stays.
 * The Settings Diagnostics log, including Ark Collapsible, brought the client to about 727 KB
 * on ee48fd9's 711,696-byte baseline. Encoding the Poyo.ai video composer's repeated field
 * columns and values in their own table reduced the client to 724,433 bytes, 559 under the
 * same budget. The expanded composer rows and their property order are pinned by tests.
 * Reusing the field tables for both providers' image rows and sharing the video cells' wire names
 * and values reduced the standalone M5 build to 710,043 emitted bytes, 14,949 under the ceiling.
 * Expanded rows retain their values and property order.
 * The Wan 2.6 size admission on main at 07d799d emitted 723,338 bytes. Keeping video Review
 * representatives out of the browser reduced that to 720,984 bytes, leaving 4,008 bytes
 * under the same ceiling.
 * The provider support report on the Diagnostics log base emitted 719,746 bytes,
 * leaving 5,246 bytes under the same ceiling.
 * On the merged D2 diagnostics spec base (6d7ea75), the client emitted 710,331 bytes.
 * The standalone report with the eligibility and timing fixes emitted 720,201 bytes on
 * 2026-12-11, 4,791 bytes under the same ceiling.
 * With the local WAV and first-frame changes on fdd33cd, the report build emitted 724,034
 * bytes. Tree-shaking the video Review representatives from the browser cut it to 721,843
 * bytes, leaving 3,149 bytes under the same ceiling.
 * Integrating the report and focus fix with main 07d799d on 2026-12-11 exceeded the gate at
 * 729,544 bytes. Serving picker choices in Image and Video page data omitted the projections
 * from the static client. On 4c3c3c3, production and WAV fixture builds each emitted 718,458 bytes
 * of JavaScript and CSS, leaving 6,534 under the 724,992-byte ceiling.
 * With main c9e6a1a, production and WAV fixture builds each emit 718,458 bytes (6,534 free),
 * 4,354 fewer than main's 722,812. The G14c fixture emits 718,442 (6,550 free).
 * On a fresh claimed installation, uncompressed authenticated `__data.json?x-sveltekit-invalidated=01`
 * responses grow from 35,294 to 43,578 bytes on Image (+8,284) and from 582 to 10,791 on Video
 * (+10,209). In the WAV fixtures, Image is the same and Video grows from 574 to 10,782 (+10,208).
 * The built pickers retain all 242 options and their 82 Review-only panels.
 * With main 7a02139 (Wan 2.6 explicit sizes), production and WAV fixture builds each emit
 * 718,983 bytes (6,009 free), 2,001 fewer than main's 720,984. The G14c fixture emits
 * 718,967 bytes (6,025 free), versus 720,968 on main. On a fresh claimed installation,
 * uncompressed authenticated `__data.json?x-sveltekit-invalidated=01` grows from 35,294 to 43,578
 * bytes on Image (+8,284) and from 582 to 10,671 on Video (+10,089) in production and G14c.
 * In the WAV fixtures, Image is the same and Video grows from 574 to 10,662 (+10,088).
 * All 242 picker options and 81 Review-only panels match main, including the two held ToAPIs
 * Hailuo models. Wan 2.6 is a Queue choice on both builds.
 * With main b002a2c4 (Qwen WebP qualification), production and WAV fixture builds each emit
 * 719,295 bytes (5,697 free), 2,019 fewer than main's 721,314. The Qwen fixture emits 719,545
 * bytes (5,447 free) and G14c emits 719,279 (5,713 free). The authenticated raw Image and Video
 * responses retain the sizes above, and all 242 picker options and 81 Review-only panels match
 * main. The WAV and G14c fixtures also retain all picker options.
 * With Jobs prompt previews, Image Review bundles only image pricing. Ordinary and WAV builds
 * emit 721,060 bytes of client JS and CSS, leaving 3,932 under the cap. Authenticated Image
 * page data measures 43,559 bytes in both builds. Video measures 10,652 bytes in ordinary
 * and 10,660 in WAV (identity encoding), matching the landed #219 base.
 *
 * With Studio upload progress on the #219 base, the browser reads compact ToAPIs video
 * composer rows. The server keeps the full rows and video Review evidence. Qwen still-WebP
 * uses the ordinary build. Production and WAV each emit 722,516 bytes of client JS and CSS
 * (2,476 bytes free). G14c emits 722,500 bytes (2,492 free).
 * Authenticated Image page data measures 43,578 bytes in all three builds. Video measures
 * 10,671 bytes in production and G14c and 10,662 in WAV (identity encoding).
 *
 * Combining upload progress with Jobs prompt previews on main 26db614 first emitted
 * 725,892 bytes. Serving the compact ToAPIs composer projection in authenticated Video
 * page data brings ordinary and WAV to 722,629 bytes (2,363 free) and G14c to 722,613
 * (2,379 free). The 28 ToAPIs rows retain their signed key order.
 * On a fresh claimed installation, uncompressed authenticated Image page data remains
 * 43,578 bytes. Video grows from 10,671 to 17,368 bytes in ordinary and G14c and from
 * 10,662 to 17,369 bytes in WAV. All 242 picker options and 81 Review-only panels match main.
 *
 * With main 34982d2 and its Image estimator, ordinary, WAV and G14c each emit
 * 722,580 bytes, leaving 2,412 below the 724,992-byte cap. G14c uses production
 * projections. On the same fresh-installation probe, Image is 43,578 bytes in all profiles.
 * Video is 17,368 bytes in ordinary and G14c and 17,369 bytes in WAV. Empty Jobs and
 * Diagnostics page data remain at 286 and 63 bytes respectively. Picker options and
 * Review-only panels retain parity with main.
 *
 * With Activity on landed #216 (858c60e), ordinary, WAV and G14c clients each emit
 * 722,704 bytes, leaving 2,288 bytes under the cap. The build packs the generated ToAPIs
 * video composer projection with the image projections. Poyo.ai's composer is served in
 * authenticated Video page data. The ordinary Video response grows from 17,368 to 26,160
 * uncompressed bytes. Image remains at 43,578 bytes.
 *
 * Landed Bria GIF qualification (#223) carries one compact composer per provider and the
 * source-clip wording in authenticated Video data. It packs both Image projections in the
 * client. The Run again integration serves those Image projections together in a gzip-packed
 * authenticated response so the client retains its reserve. The server and client expand
 * the composers in the same row and operation-key order.
 * The Video page also receives rendered first-frame guidance and exact shape limits, keeping
 * the evidence and its formatter on the server.
 *
 * Hashing Panda colour variables while retaining recipe class names saves 1,760 CSS bytes.
 * On eb12a3b2 the client falls from 721,554 to 719,794 bytes, leaving 5,198 free.
 *
 * On ffb877a9 with #254, hashing Panda classes and resolving the Settings recipes and
 * navigation drawer at build time cuts emitted JS and CSS from 720,033 to 700,996 bytes.
 * That leaves 23,996 bytes under the same ceiling.
 *
 * Serving Image Review's verification, Gallery and reference limits in the packed composer
 * reduces the client from 720,830 to 716,168 bytes (8,824 free). The packed
 * Image data grows from 10,116 to 11,796 bytes. Draft-dependent wording stays offline.
 *
 * On d3f5a51a the browser stops shipping Z-Image's wire parser, static composer copy the page
 * data can carry, repeated link fields, consent rules and helpers, and pricing keys it never
 * reads. The light palette is defined once, which saves 278 CSS bytes. Files on disk fall from
 * 721,865 to 716,823 bytes (8,169 free). Opening Image loads 517,340 bytes of JS and CSS,
 * down from 520,301, and Video 433,486, down from 434,889. Image's composer page data grows
 * by 1,024 bytes.
 *
 * On 26c0f68c a second trim shares the composers' repeated blocks and serves fixed page and
 * preview wording as page data. Files on disk fall from 721,469 to 718,514 bytes
 * (6,478 free). Opening Image loads 517,872 bytes, down from 519,745, and Video 435,670,
 * down from 436,135.
 *
 * On e2d008ecc the diagnostic disclosure uses its existing button and local state.
 * Dropping Ark Collapsible takes the client from 718,492 to 712,362 bytes.
 * Image loads 514,697 bytes, down from 515,356. Video loads 434,326, down from 434,843.
 *
 * This hook measures the bundle before SvelteKit fills in its entry files and builds the service
 * worker, so it reads about 2,540 bytes low. `checkClientHeadroom` adds up the files on disk,
 * decides whether 2 KiB stays free and prints what each composer loads. Judge a trim by both:
 * a helper that lands in another page's chunk can shrink the total and still load more.
 *
 * Headroom policy: a change that leaves less than 2 KiB under the budget first stops shipping
 * what the browser never reads. Only when nothing is left to trim does the budget rise, on
 * purpose, to the next KiB at least 2 KiB above the measured size, recorded here.
 */
export const clientBudgetBytes = 708 * 1024;

type Output =
	| { type: "chunk"; code: string; moduleIds?: readonly string[] }
	| { type: "asset"; source: string | Uint8Array };

/**
 * Modules only the server and the deriver read: generated projections and the reviewed catalog
 * rules. The browser must never bundle them.
 */
const serverOnly = [
	"src/lib/server/providers/poyo/image-contracts.json",
	"src/lib/server/providers/poyo/queue-schemas.json",
	"src/lib/server/providers/poyo/seedance-frame-calibrations.ts",
	"src/lib/server/providers/poyo/seedance-frame-qualification.ts",
	"src/lib/server/providers/poyo/text-frame-calibrations.ts",
	"src/lib/server/providers/poyo/text-frame-evidence.ts",
	"src/lib/server/providers/poyo/text-frame-qualification.ts",
	"src/lib/server/providers/poyo/video-queue.json",
	"src/lib/server/providers/toapis/image-contracts.json",
	"src/lib/server/providers/toapis/queue-schemas.json",
	"src/lib/shared/media-catalog/derived-verified.ts",
	"src/lib/shared/media-catalog/follow-notes.ts",
	"src/lib/shared/media-catalog/image-verified.ts",
	"src/lib/shared/media-catalog/poyo-formats.json",
	"src/lib/shared/media-catalog/poyo-picker.json",
	"src/lib/shared/media-catalog/poyo-queue.json",
	"src/lib/shared/media-catalog/poyo-video-queue.json",
	"src/lib/shared/media-catalog/toapis-picker.json",
	"src/lib/shared/media-catalog/toapis-queue.json",
	"src/lib/shared/media-catalog/toapis-video-queue.json",
	"src/lib/shared/media-catalog/toapis-video-rows.ts",
];

// Image and video composers receive only the choices derived from ToAPIs descriptors.
const toapisDescriptor = /(src\/lib\/shared\/media-catalog\/toapis\/.+\.ts)$/;

/**
 * Panda's style runtime. The build transform resolves each css() and recipe call to class names,
 * so a client chunk that bundles these holds a call the transform left to the runtime.
 */
const pandaRuntime = /(?:^|\/)(styled-system\/(?:helpers|recipes\/runtime)\.js)$/;

const videoReview = /(src\/lib\/server\/services\/queue\/derived-video\/review(?:\.ts|\/.+))$/;
const poyoCatalog = /(src\/lib\/server\/providers\/poyo\/catalog\/.+)$/;

/** The server-only module a client module ID names, or undefined. */
const serverOnlyPath = (id: string) =>
	serverOnly.find((path) => id.endsWith(`/${path}`)) ??
	toapisDescriptor.exec(id)?.[1] ??
	videoReview.exec(id)?.[1] ??
	poyoCatalog.exec(id)?.[1];

/** The bytes of JavaScript and CSS one client bundle emits. */
export function clientBytes(bundle: Record<string, Output>) {
	let total = 0;
	for (const [name, output] of Object.entries(bundle)) {
		if (!/\.(m?js|css)$/.test(name)) continue;
		total +=
			output.type === "chunk"
				? Buffer.byteLength(output.code)
				: typeof output.source === "string"
					? Buffer.byteLength(output.source)
					: output.source.byteLength;
	}
	return total;
}

/** Fails the client build when its JavaScript and CSS exceed the recorded budget. */
export function clientBudget(budget = clientBudgetBytes): Plugin {
	return {
		name: "siluet-client-budget",
		apply: "build",
		generateBundle(_options, bundle) {
			if (this.environment?.name !== "client") return;
			const outputs = Object.values(bundle as unknown as Record<string, Output>);
			for (const output of outputs)
				for (const id of output.type === "chunk" ? (output.moduleIds ?? []) : []) {
					const path = serverOnlyPath(id);
					if (path) this.error(`The client bundle includes the server-only ${path}.`);
					const runtime = pandaRuntime.exec(id)?.[1];
					if (runtime) this.error(`The client bundle includes Panda's runtime ${runtime}.`);
				}
			const total = clientBytes(bundle as unknown as Record<string, Output>);
			if (total > budget)
				this.error(`The client bundle is ${total} bytes, over its ${budget}-byte budget.`);
		},
	};
}
