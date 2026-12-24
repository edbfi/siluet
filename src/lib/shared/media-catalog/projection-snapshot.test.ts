// The rows each browser projection's reader exports, pinned before the compact format: the
// canonical pin equals the file's SHA-256 as `catalog:derive` wrote it before the trim, and the
// order pin is `JSON.stringify` of the rows as the reader exports them. Update the pins for
// intentional row changes. Each pin hashes named fields, never the whole projection.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { isKlingNamed } from "../gallery/kling-image-set";
import { canonicalJson } from "./canonical";
import { queueRevision, poyoQueueRows as queueRows } from "./image-queue";
import { poyoPickerRows } from "./picker";
import imageProjection from "./poyo-queue.json";
import videoProjection from "./poyo-video-queue.json";
import { videoQueueRevision, videoQueueRows } from "./video-queue";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const canonical = (value: object) => sha256(`${canonicalJson(value)}\n`);
const order = (rows: readonly unknown[]) => sha256(JSON.stringify(rows));

test("the video composer rows keep today's values and property order", () => {
	// Re-pinned on purpose when Wan 3.0's frame rows offered adaptive at 480p and 720p
	// (`805f4435…` and order `9481c021…` before), and when its two reference rows queued
	// (`4e3407ce…` before), and when those held 1080p (`9f2dcf74…` and order `b5b3199a…` before).
	// The 31c3c39 re-pin moves the revision, drops retired Seedance 1.5 Pro's three rows and reads
	// LTX 2.5's D4 from both schemas (`819d18c0…` and order `1fa37f04…` before). MAGI-2's and Kling
	// 3.0's and 3.0 Turbo's Standard and Pro text rows then queued on their model pages (`30cfe2b3…`
	// and order `97f3b6f0…` before). MAGI-2's text then drops `auto` (`c0d13ef9…` and order `0897490f…` before),
	// then holds 21:9 over the caps and 4:3 and 3:4 as an area tier (`73617218…` and order `e3e6ddb1…`
	// before). The 2026-12-10 re-pin drops retired Veo 3.1 Fast's and Quality's four rows, and Lite's
	// contract binds its own spec input (`8e89b6d8…` and order `1d79c176…` before). The c7d4ccd
	// re-pin moves the revision and date alone (`1a64f26e…` before; the order stands). The text rows
	// of Veo 3.1 Fast, Quality and Lite Official and Omni Flash then queue, their WebM example holds
	// lifted on documentation; without them the rows keep `ddb7c47b…` and order `c0dd2ecf…`. Host
	// and maker frame documentation then queues six rows (2026-12-10): Hailuo 02's and Kling O3
	// Standard's and Pro's text and Seedance 2.0's, 2.0 Mini's and 2.5's reference modes; without them
	// the rows keep `d85a4ed6…` and order `2c2fab20…`. G14c opens five cells on the Seedance 2
	// and FLUX 3 text rows (`445f9eb1…` and order `c738e5c4…` before).
	// ecfa180 narrows only Omni 1.1’s image-reference maximum, from seven to six.
	// C2 admits one Seedance 2.5 text setting and starts there (f8552d35…, order 8c0709ba… before).
	// The tier decision opens fixed ratios on MAGI-2 text and on H3 Max and Wan 3.0 references.
	// Only Standard now offers up to 50 public reference images (6c54fab3…, order 1f0acaec… before).
	// Only the eight HappyWan rows gain three wide 1080p and three Adaptive choices.
	// Seedance 2 Fast and Mini text offer Auto and still start at 1:1 (0d788f02… before).
	// All six Seedance 2 frame rows offer Auto at 480p and 720p. Their defaults stay fixed.
	// Seedance 2.5 text adds Auto at 480p and 720p. Its 1080p default stays fixed.
	// Seedance 2 Standard text adds both Auto tiers while retaining the fixed fallback.
	// Runway Gen-4.5 gains one reference row. Its text row is unchanged.
	// Both FLUX 3.1 text modes gain Auto only at 720p.
	const { publishedAt } = videoProjection;
	// Kling 3.0 Standard pairs alone offer named subjects.
	const withSubjects = videoQueueRows.filter((row) => row.subjects);
	expect(withSubjects.map(({ key }) => `${key.model} ${key.operation}`)).toEqual([
		"kling-3.0/standard first-and-last-frame-to-video",
	]);
	const rows = videoQueueRows.map(({ subjects: _subjects, ...row }) => row);
	expect(canonical({ publishedAt, revision: videoQueueRevision, rows })).toBe(
		"b0a0e4ab0d59a6b4c8bc17a8c828d38a99d6113383d0983245249caf4e90b8c4",
	);
	expect(order(rows)).toBe("a850b7924340007b0689a69081b6fc012c926f0f563e89236d3d5d6d27952f91");
	const added = [
		"runway-gen-4.5 reference-to-video",
		"seedance-2.6 text-to-video",
		...["happywan", "happywan-prime", "kling-4.0"].flatMap((model) =>
			[
				"text-to-video",
				"first-frame-to-video",
				"first-and-last-frame-to-video",
				"reference-to-video",
			].map((operation) => `${model} ${operation}`),
		),
		"veo3.1-fast-official first-and-last-frame-to-video",
		"veo3.1-fast-official reference-to-video",
		"veo3.1-quality-official first-and-last-frame-to-video",
		"veo3.1-quality-official reference-to-video",
		"muse-video-2 text-to-video",
		"muse-video-2 first-frame-to-video",
		"muse-video-2 reference-to-video",
		"pixverse-v7 text-to-video",
		"pixverse-v7 first-frame-to-video",
		"pixverse-v7 reference-to-video",
		"kling-4.5-preview text-to-video",
		"kling-4.5-preview first-frame-to-video",
		"kling-4.5-preview first-and-last-frame-to-video",
		"magi-2 reference-to-video",
		"seedance-2.5 first-frame-to-video",
		"seedance-2.5 first-and-last-frame-to-video",
		"wan2.2-text-to-video-fast text-to-video",
		"flux-3.1/image-to-video first-frame-to-video",
		"flux-3.1/reference-to-video reference-to-video",
		"flux-3.1/text-to-video text-to-video",
		"flux-3.1-fast/text-to-video text-to-video",
		"grok-imagine-video-1.5 first-frame-to-video",
		"happy-horse first-frame-to-video",
		"happy-horse-1.1 first-frame-to-video",
		"kling-2.1/standard first-frame-to-video",
		"kling-3.0/standard first-and-last-frame-to-video",
		"kling-3.0-turbo/standard first-frame-to-video",
		"hailuo-2.3 text-to-video",
		"hailuo-2.3 first-frame-to-video",
		"hailuo-02 text-to-video",
		"kling-o3/pro text-to-video",
		"kling-o3/standard text-to-video",
		"kling-o3/standard first-frame-to-video",
		"kling-o3/standard first-and-last-frame-to-video",
		"seedance-2 reference-to-video",
		"seedance-2-mini reference-to-video",
		"seedance-2.5 reference-to-video",
	];
	const kept = videoQueueRows.filter(({ key }) => !added.includes(`${key.model} ${key.operation}`));
	expect(canonical({ publishedAt, revision: videoQueueRevision, rows: kept })).toBe(
		"fb1d98c3bd230a36d74c49d87521749b369946bfa907bc1f5b83a06dada47898",
	);
	expect(order(kept)).toBe("599eb49b89e5ad8880393329adc4adca0373ce8aa93c60261cc2667a8cb3128e");
});

test("the image queue rows keep today's values and property order", () => {
	// `JSON.stringify(row.key)` is what the server stores in `image_job.contract`. Re-pinned on
	// purpose for Ideogram 4.6's Images field and its two count bindings (`d02ebc16…` before), and
	// again for S2's six Images fields and count bindings (`564ee45b…` before), S4's six GPT
	// Images fields (`ea9f6333…` before), Kling 4.0's Images on text and edit (S3, `cada7388…`
	// before), S5's six Seedream Images fields (`114e9b7e…` before), Kling O1's and O3's three
	// Images fields (S6, `0facc06a…` before), Wan 2.7's four Images fields (S7, `e665561e…`
	// before) and the Kling series' fields, references, count binding and reference file bounds (S9,
	// `37033df4…` before). Seedream 5.0 Pro's two rows then queue on their model page (`ef26c5b5…`
	// before). The 31c3c39 re-pin moves the revision and reads Recraft V4.1's D4 from both
	// schemas (`12659742…` before). Rows then ship their `expected` type, and Recraft V4.1's three
	// rows their spec's WebP (`438a17a8…` before). Nano Banana 3's text and edit then queued on its
	// docs page, its 8K held (`54d5f7a2…` before), and refused a transparent JPEG (`6033886c…` before).
	// The c7d4ccd re-pin moves the revision and date alone (`75b25cff…` before; the order stands).
	// ecfa180 moves only the revision and date. G5 adds image translation, preserving prior rows.
	// G6 adds the preferred palette and background to the three Recraft raster rows.
	// FLUX.1 Dev and Schnell add six size presets on text requests only.
	// Wan 2.7 Image and Pro add six size presets on text and edit.
	// Kling Image 4.0 records element availability on edit and ordered series inputs.
	// 51e1b35 also moves the price basis of GPT Image 2.6 Fixed, whose catalog drops 2K and 4K.
	// Kling O1 and O3 then offer elements. Without that one offer every row is as it was.
	const plain = queueRows.map((row) => {
		if (!isKlingNamed(row.key) || !row.references) return row;
		const { elements, ...references } = row.references;
		expect(elements).toBe("named");
		if (references.max) return Object.assign({}, row, { references });
		const { references: _alone, ...text } = row;
		return text;
	});
	const { publishedAt } = imageProjection;
	expect(canonical({ publishedAt, revision: queueRevision, rows: plain })).toBe(
		"ad6968c7a71945f307342c152ac5cdfc5ee24a9978ea3ac7b956455882d99b06",
	);
	// S2 adds a price binding to the two Flux 3 Klein rows, and S4–S7 an integer Images field to
	// the six GPT, six Seedream, three Kling O and four Wan 2.7 rows, so their property order
	// changes too, and S3 adds a price binding to Kling 4.0's text row (`1536a554…` before,
	// `22cf5e02…` after S3, `7242da9b…` after S5, `5b5b7e91…` after S6). S9 gives the Kling
	// series fields, references with their file bounds and a price binding (`351e53df…` before),
	// and Seedream 5.0 Pro's two rows follow (`9f965b98…` before), then Recraft V4.1's D4 at
	// 31c3c39 (`e8554c34…` before), and the shipped `expected` type (`3853287d…` before), then Nano
	// Banana 3's two rows (`f88a284d…` before) and their transparent-JPEG combination (`139778fc…`
	// before).
	expect(order(plain)).toBe("cd2a9440de6471309a427711d46524c0fe4090e2607ec92c246644118c3a8c0a");
});

test("Poyo.ai's picker rows keep today's values and property order, with their provider", () => {
	// Re-pinned on purpose in G10a T3: `poyo-picker.json` states its one provider as
	// `shared.provider: "poyo"`, so every expanded row gains `provider` between `operations` and `queue`. No other field moved:
	// the next test checks the rows without the shared provider. Seedream 5.0 Pro's rows then
	// moved to Queue (`9090f090…` before; without the provider, `5c9ac04a…`), and then Wan 3.0's
	// reference rows (`10eca1de…`; without the provider, `16a10efa…`). The 31c3c39 re-pin adds
	// four Review-only rows and retires Seedance 1.5 Pro's (`da2e4c70…` and order `8c613d0b…`
	// before; without the provider, `50eecbd1…` and `a5825733…`). Its review names HappyWan's
	// anyOf duration as its reason (`60535baf…` and order `73693d00…` before; without the
	// provider, `16ea32f3…` and `8cf834a3…`). MAGI-2 and Nano Banana 3 then say Siluet has yet to
	// record their output count (`bcfa3f28…` and order `2f26e04b…` before; without the provider,
	// `d105adad…` and `37a24e4b…`). Their one-output notes and Kling 3.0's and 3.0 Turbo's then move
	// seven rows to Queue (`882eb7dd…` and order `38bdd9ba…` before; without the provider,
	// `b1f15ffc…` and `cfd5cf4e…`). The 2026-12-10 re-pin says Poyo.ai retired Veo 3.1 Fast and
	// Quality, which leave Queue (`f590b697…` and order `b89954ec…` before; without the provider,
	// `b5b16c92…` and `3bea3f5c…`). Flux 3.1's four IDs then join as Review-only rows that the
	// catalog does not list (`01c19606…` and order `1058c007…` before; without the provider,
	// `7ded494c…` and `6463d48b…`). At c7d4ccd the catalog lists them, so each names its next
	// missing fact: one output for text, a frame size for the frame and reference modes
	// (`06cacc67…` and order `e58c6847…` before; without the provider, `18dbc701…` and `66a625bc…`).
	// The measured Save limit then gives wan2.2-text-to-video-fast its one-output reason, and the
	// lifted WebM example holds queue four text keys whose other modes read the frame hold
	// (`e425ee8a…` and order `922de109…` before; without the provider, `09617dfa…` and `fdec284a…`).
	// Google's Gemini Omni statement covers text to video alone, so Omni Flash's other modes read its
	// WebM hold again (`9bc86a73…` and order `a9f0c8b0…` before; without the provider, `c7870287…` and
	// `d581fb13…`), and so do Veo 3.1 Lite Official's, since Google's page contradicts itself on its
	// image inputs (`1aee5ba4…` and order `38227ed8…` before; without the provider, `6484287e…` and
	// `ab21bcc4…`). Host and maker frame documentation (2026-12-10) moves Hailuo 02's, Kling O3's
	// and the three Seedance rows' newly queued operations to Queue, and Kling O3's and Seedance 2.5's
	// remaining modes name their next missing fact (`ac07fc6b…` and order `1f2392f7…` before; without
	// the provider, `b6a815b7…` and `c94196b9…`).
	// ecfa180 adds eleven Review-only Midjourney rows. Wan 2.2 Fast and all four Flux 3.1 IDs join Queue.
	// M7 adds Layerize to Queue, followed by G5 image translation, eight HappyWan operations and four Kling 4.0 modes.
	expect(canonical({ rows: poyoPickerRows })).toBe(
		"7985da08929493d879816cac8142dbc106bb083864ce7b45ddc953ec2985c9ac",
	);
	expect(order(poyoPickerRows)).toBe(
		"858fa734fb241417e766daf0c5e456cf5657d49466ddba9a773c410d51554f04",
	);
});

test("without their provider, Poyo.ai's picker rows match the current compact projection", () => {
	const rows = poyoPickerRows.map(({ provider: _provider, ...row }) => row);
	expect(canonical({ rows })).toBe(
		"e31599a87b72c989a513104298ece836e12c67a4d8c53c22e21fdcc1c0db6446",
	);
	expect(order(rows)).toBe("00adf553369d4962fe335fccc5e917c7459f931049834c45f1f2f4eb3e72d318");
});
