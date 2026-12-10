import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { expandRows, type Tabulated } from "../../src/lib/shared/media-catalog/projection-tables";
import { releasedOperations } from "../../src/lib/shared/media-catalog/registry";
import { outputNotes } from "../../src/lib/shared/media-catalog/rules";
import { deriveRows, pinned } from "./derive";
import { pickerPath, pickerRows, renderPicker, reviewOnlyReason } from "./picker";

const committed = readFileSync(pickerPath, "utf8");
const rows = deriveRows();
const picker = pickerRows(rows);
const reason = (model: string) => picker.find((row) => row.model === model)?.reason;

test("the picker projection reproduces byte for byte, canonical and far smaller than the rows", () => {
	expect(renderPicker()).toBe(committed);
	expect(`${canonicalJson(JSON.parse(committed))}\n`).toBe(committed);
	const rowsBytes = readFileSync(
		new URL("../../src/lib/shared/media-catalog/poyo-rows.json", import.meta.url),
	).byteLength;
	expect(Buffer.byteLength(committed)).toBeLessThan(rowsBytes / 4);
});

test("the picker projection states each repeated reason and operation list once", () => {
	// The compact format of projection-tables.ts: tables, the one provider in `shared` (G10a) and
	// each row as an array of its columns.
	const file = JSON.parse(committed) as Tabulated;
	expect(file.shared).toEqual({ provider: "poyo" });
	expect(Object.keys(file.tables ?? {}).sort()).toEqual(["media", "operations", "queue", "reason"]);
	expect(file.columns).toContain("model");
	// No row reads "Poyo.ai does not document that it returns one video" once Kling 3.0 binds.
	expect(file.tables?.reason).toHaveLength(25);
	const expanded = expandRows(file);
	expect(expanded).toStrictEqual(picker);
	expect(JSON.stringify(expanded)).toBe(canonicalJson(picker));
});

test("a retired model is Review-only and says Poyo.ai retired it (31c3c39)", () => {
	const row = picker.find((entry) => entry.model === "seedance-1.5-pro");
	expect(row).toMatchObject({ media: "video", reason: "Poyo.ai retired this model" });
	expect(row?.queue).toBeUndefined();
});

test("HappyWan, added at 31c3c39, stays Review-only on its first unverified requirement", () => {
	const derived = (model: string) => rows.find((row) => row.model === model);
	for (const model of ["happywan", "happywan-prime"])
		expect(picker.find((row) => row.model === model)?.queue).toBeUndefined();
	// HappyWan documents 2–45 s (`happywan.md` lines 51 and 66), but its duration schema puts that
	// range in an anyOf branch, so the duration schema holds it, not a missing maximum.
	for (const model of ["happywan", "happywan-prime"]) {
		expect(reason(model)).toBe("Poyo.ai's duration schema uses a form Siluet does not read yet");
		// Its output_format offers MP4 and MOV containers, never an image type Gallery checks.
		const format = derived(model)?.options.find(({ field }) => field === "output_format");
		expect(format?.gap).toBeUndefined();
	}
});

test("Nano Banana 3 records one image from its docs page, MAGI-2 one MP4 from its model page", () => {
	// `nano-banana-3.md` line 58 states one image per request; the note binds the page's pinned
	// SHA-256. MAGI-2's model page shows one MP4 under one model-level Output Schema (G7), and its
	// docs page agrees ("A finished task returns one MP4 file", `magi-2.md` line 57).
	const docs = "https://docs.poyo.ai/api-manual/image-series/nano-banana-3.md";
	const derived = (model: string) => rows.find((entry) => entry.model === model);
	for (const operation of ["text-to-image", "reference-image-edit"]) {
		expect(derived("nano-banana-3")?.outputPending?.[operation]).toBeUndefined();
		expect(
			outputNotes.find((note) => note.model === "nano-banana-3" && note.operation === operation),
		).toEqual({
			model: "nano-banana-3",
			operation,
			quote: "Each request returns one image",
			source: {
				kind: "page",
				url: docs,
				sha256: "62c4b07f55bfb3cc913eb557aa6bd9bd866b0129c748b3f0cf62148cc138a94d",
			},
		});
		expect(pinned.pages?.[docs]?.outputs["nano-banana-3"]?.[operation]).toContain(
			"Each request returns one image",
		);
	}
	const magi = "https://poyo.ai/models/magi-2/llms.txt";
	for (const operation of [
		"text-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
		"reference-to-video",
	]) {
		expect([operation, derived("magi-2")?.outputPending?.[operation]]).toEqual([
			operation,
			undefined,
		]);
		expect(
			outputNotes.find((note) => note.model === "magi-2" && note.operation === operation)?.source,
		).toEqual({
			kind: "page",
			url: magi,
			sha256: "4dd1641546c505aa07c6887a4dd81e84e1de52f07832517864d84f19bcdfa191",
		});
		expect(derived("magi-2")?.examples?.[operation]).toBe("mp4");
	}
	// Nano Banana 3 queues both modes. MAGI-2's text key queues; its frame and reference keys keep
	// their undocumented frame size.
	expect(picker.find((row) => row.model === "nano-banana-3")?.queue).toEqual([
		"text-to-image",
		"reference-image-edit",
	]);
	expect(picker.find((row) => row.model === "magi-2")?.queue).toEqual(["text-to-video"]);
});

test("the Kling 3.0, 3.0 Turbo, O3 and 4.0 model pages bind one output for text-to-video", () => {
	// G7: each page has one model-level Output Schema whose example `files` holds one MP4.
	const site = "https://poyo.ai/models";
	const pages = {
		"kling-3-api": {
			sha256: "e498a7f0bbac481b308761f3b50464605e4cad8a34066941aa09fa8b82629e35",
			models: ["kling-3.0/standard", "kling-3.0/pro", "kling-3.0/4K"],
		},
		"kling-3-0-turbo": {
			sha256: "9c1d248b16271c70008faea75ec1364f68e7b8f8a5636050e60836cbaf547bfe",
			models: ["kling-3.0-turbo/standard", "kling-3.0-turbo/pro"],
		},
		"kling-o3-api": {
			sha256: "9d7b36882e4cfeca49f14a1b1552c22c17f52dafeb05ecc7d9b6164eb13b61b6",
			models: ["kling-o3/standard", "kling-o3/pro", "kling-o3/4K"],
		},
		"kling-4-0": {
			sha256: "e4fa8d6e46470ad2683accb52b644a5a37a1177cce627a8d566da91d537828c4",
			models: ["kling-4.0"],
		},
	};
	for (const [slug, { sha256, models }] of Object.entries(pages))
		for (const model of models) {
			const note = outputNotes.find(
				(entry) => entry.model === model && entry.operation === "text-to-video",
			);
			expect([model, note?.source]).toEqual([
				model,
				{ kind: "page", url: `${site}/${slug}/llms.txt`, sha256 },
			]);
			const derived = rows.find((entry) => entry.model === model);
			expect([model, derived?.outputPending?.["text-to-video"]]).toEqual([model, undefined]);
			expect([model, derived?.examples?.["text-to-video"]]).toEqual([model, "mp4"]);
		}
	// Kling 3.0 Standard and Pro and both Turbo tiers queue text-to-video. The 4K tiers document
	// only native 4K, over Gallery's caps, and Kling 4.0 keeps its oneOf schema.
	for (const model of [
		"kling-3.0/standard",
		"kling-3.0/pro",
		"kling-3.0-turbo/standard",
		"kling-3.0-turbo/pro",
	])
		expect([model, picker.find((row) => row.model === model)?.queue]).toEqual([
			model,
			["text-to-video"],
		]);
	for (const model of ["kling-3.0/4K", "kling-o3/4K", "kling-4.0"])
		expect([model, picker.find((row) => row.model === model)?.queue]).toEqual([model, undefined]);
});

test("each row lists exactly its Queue-eligible operations", () => {
	const queue = (model: string) => picker.find((row) => row.model === model)?.queue;
	expect(queue("flux-dev")).toEqual(["text-to-image", "reference-image-edit"]);
	expect(queue("nano-banana-2-edit")).toEqual(["reference-image-edit"]);
	expect(queue("qwen-image-2.1")).toEqual(["text-to-image"]);
	expect(queue("flux-2-pro-edit")).toBeUndefined();
});

test("every derived row is listed once, unless a shipped Poyo.ai operation already offers its model", () => {
	const shipped = new Set<string>(
		releasedOperations.filter(({ key }) => key.provider === "poyo").map(({ key }) => key.model),
	);
	expect([...shipped].sort()).toEqual(["h3-max", "seedream-5.5", "z-image"]);
	// G8: H3 Max is listed for its derived operations, without its shipped text.
	expect(picker.map(({ model }) => model)).toEqual(
		rows.map(({ model }) => model).filter((model) => !shipped.has(model) || model === "h3-max"),
	);
	const shippedOperations = new Set(
		releasedOperations.map(({ key }) => `${key.model} ${key.operation}`),
	);
	for (const row of picker) {
		const derived = rows.find(({ model }) => model === row.model);
		expect(row).toEqual({
			provider: "poyo",
			model: row.model,
			media: derived?.media as "image" | "video",
			operations: derived?.operations.filter(
				(operation) => !shippedOperations.has(`${row.model} ${operation}`),
			) as string[],
			// Each row's Queue operations, in the row's own operation order.
			...(row.queue && {
				queue: derived?.operations.filter((operation) => row.queue?.includes(operation)),
			}),
			reason: expect.any(String),
		});
		expect(row.reason.length).toBeGreaterThan(0);
		expect(row.reason.length).toBeLessThanOrEqual(80);
	}
});

test("each reason names the row's first blocker: its schema, its D4 state or its slice", () => {
	// A row-level pending kind comes first, in one plain sentence; poyo-rows.json keeps its detail.
	expect(reason("kling-4.0")).toBe("Poyo.ai's input schema uses forms Siluet does not read yet");
	expect(reason("ideogram-v4.6")).toBe("closed-schema Poyo.ai images are not verified yet (G6)");
	// G7 reads x-server-validation for text-to-video and G8 for the frame modes: from T8 LTX's
	// text-to-video queues, and its frame operations name G8 until they queue.
	// G8 T6 queues its frame operations; its audio-to-video keeps the construct.
	expect(reason("ltx-2.5-fast")).toBe("Poyo.ai's input schema uses forms Siluet does not read yet");
	// Held text keys name their hold, never the output reason.
	expect(reason("hailuo-02")).toBe("Poyo.ai does not document this model's video frame size");
	// Kling 3.0 Pro queues its text key on its model page; its frame keys name their hold.
	expect(reason("kling-3.0/pro")).toBe("Poyo.ai does not document this model's video frame size");
	expect(reason("kling-1.6/pro")).toBe("Poyo.ai does not document this model's video frame size");
	expect(reason("wan2.2-text-to-video-fast")).toBe(
		"Poyo.ai documents no maximum duration for Save",
	);
	// A fully queued row keeps its slice label, which the picker never shows (ruling 5).
	expect(picker.find((row) => row.model === "bria-rmbg-3.0")?.queue).toEqual([
		"image-background-removal",
	]);
	expect(reason("bria-rmbg-3.0")).toBe("closed-schema Poyo.ai images are not verified yet (G6)");
	// Kling offers the exact series cell alongside its ordinary image modes.
	expect(picker.find((row) => row.model === "kling-4.0-image")?.queue).toEqual([
		"text-to-image",
		"reference-image-edit",
		"sequential-image-set",
	]);
	for (const model of ["gpt-image-2.5-flare", "gpt-image-2.6-sunburst"])
		expect(reason(model)).toBe("Poyo.ai does not document that it returns one image");
	expect(reason("ideogram-v4.6-edit")).toBe(
		"planned for Phase 3: mask, markup and localized edits",
	);
	expect(reason("recraft-v4.1-vector")).toBe("planned for Phase 3: GIF and SVG output");
	expect(reason("flux-3-max/keyframes-to-video")).toBe(
		"a required input takes a form Siluet does not read yet",
	);
	// A text-to-image row with no documented count and no evidence of one output.
	expect(reason("flux-2-pro")).toBe("Poyo.ai does not document that it returns one image");
	expect(reason("qwen-image-3")).toBe("Poyo.ai does not document that it returns one image");
	// An edit-only row names its own operation's output reason; a model's text-to-image is never
	// held by its edit's.
	expect(reason("nano-banana-edit")).toBe("Poyo.ai does not document that it returns one image");
	expect(reason("seedream-5.0-flash-edit")).toBe(
		"Poyo.ai does not document that it returns one image",
	);
	expect(picker.find((row) => row.model === "qwen-image-2.1")?.queue).toEqual(["text-to-image"]);
	// Otherwise the slice that holds the row's first operation, as catalog:coverage assigns it.
	expect(reason("flux-dev")).toBe("Poyo.ai text-to-image is not verified yet (G4)");
	// From T7 the projected video rows queue text-to-video; G8 reads x-server-validation for their
	// frame operations, so the first operation outside the queue names G8.
	// T7 queues Gemini 1.2's frame operations; its reference and edit modes keep the construct.
	expect(picker.find((row) => row.model === "gemini-omni-1.2-flash")?.queue).toEqual([
		"text-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
		"reference-to-video",
	]);
	// G8b queues its reference mode too; the edit mode keeps the construct.
	expect(reason("gemini-omni-1.2-flash")).toBe(
		"Poyo.ai's input schema uses forms Siluet does not read yet",
	);
	// T5 queues Kling 4.0 Flash's first frame, and G8b its reference mode; its edit mode keeps the
	// construct.
	expect(picker.find((row) => row.model === "kling-4.0-flash")?.queue).toEqual([
		"text-to-video",
		"first-frame-to-video",
		"reference-to-video",
	]);
	expect(reason("kling-4.0-flash")).toBe(
		"Poyo.ai's input schema uses forms Siluet does not read yet",
	);
	expect(picker.find((row) => row.model === "ltx-2.5-fast")?.queue).toEqual([
		"text-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
	]);
	// From T9 wan2.5 queues in full; like bria-rmbg-3.0 it keeps its slice label, never shown.
	expect(picker.find((row) => row.model === "wan2.5-text-to-video")?.queue).toEqual([
		"text-to-video",
	]);
	// Closed-schema image rows queue after the acknowledgement (G6); a gpt edit waits on question 9.
	expect(picker.find((row) => row.model === "gpt-image-2.6-fixed")?.queue).toEqual([
		"text-to-image",
	]);
	expect(reason("gpt-image-2.6-fixed")).toBe("Poyo.ai does not document that it returns one image");
	// From T8 Seedance 2.5's text-to-video queues; G8 holds its frame operations (ruling 4).
	expect(reason("seedance-2.5")).toBe("Poyo.ai does not document this model's video frame size");
	expect(reason("poyo-ai/image-translator")).toBe("open question: target-language option");
	expect(reason("kling-4.0-long-image")).toBe("open question: documented output bound");
	expect(reason("create-music-video")).toBe(
		"planned for Phase 3: music and parent-task prerequisites",
	);
});

test("every pending kind reads as one plain sentence, and an unknown kind is refused", () => {
	const row = rows.find(({ model }) => model === "flux-dev");
	if (!row) throw new Error("flux-dev has no derived row.");
	const plain = (pending: string) => reviewOnlyReason({ ...row, pending: [pending] });
	expect(plain("service chat/sync")).toBe("Poyo.ai runs it as a service Siluet does not call yet");
	expect(plain("not in the pinned catalog")).toBe(
		"Siluet's copy of Poyo.ai's catalog does not list it",
	);
	expect(plain("no valid minimal request: /input/prompt must be string")).toBe(
		"Siluet cannot build a valid request from Poyo.ai's schemas yet",
	);
	expect(() => plain("schema drifted")).toThrow("No plain reason for flux-dev (schema drifted).");
	for (const { reason } of picker)
		expect(reason).not.toMatch(/allOf|oneOf|x-server|pattern|nested|pinned|re-pins|D4|service /);
});

test("a blocking D4 state reads plainly", () => {
	const row = rows.find(({ model }) => model === "flux-dev");
	if (!row) throw new Error("flux-dev has no derived row.");
	expect(reviewOnlyReason({ ...row, pending: ["D4 contradiction"] })).toBe(
		"Poyo.ai's schemas disagree on the filtering field",
	);
	expect(reviewOnlyReason({ ...row, pending: ["D4 unknown"] })).toBe(
		"the filtering field is not derived yet",
	);
	expect(reviewOnlyReason({ ...row, pending: ["D4 refused"] })).toBe(
		"Poyo.ai refuses the filtering field",
	);
});

test("every reason a Queue row is refused reads plainly, and an unknown one is refused", () => {
	const row = rows.find(({ model }) => model === "flux-dev");
	if (!row) throw new Error("flux-dev has no derived row.");
	const queued = (reason: string) =>
		reviewOnlyReason(row, [{ model: "flux-dev", operation: "text-to-image", reason }]);
	expect(queued("class not yet qualified: number")).toBe(
		"its number options are not qualified yet (G4)",
	);
	expect(queued("Gallery saves none of its output formats")).toBe(
		"Gallery cannot save the image types this model offers",
	);
	expect(queued("output format is not a typed enum")).toBe(
		"Siluet cannot read this model's output format option yet",
	);
	expect(queued("no evidence of one output")).toBe(
		"Poyo.ai does not document that it returns one image",
	);
	expect(queued("no documented limit: read the model page")).toBe(
		"Siluet has not reviewed this model's prompt limit yet",
	);
	expect(queued("no prompt field")).toBe("Poyo.ai's schema has no prompt field for it");
	expect(queued("it offers no size value Siluet can send")).toBe(
		"Siluet cannot send any value of one of its options yet",
	);
	expect(queued("the preselected request does not validate: /input/size must be string")).toBe(
		"Siluet cannot build a valid request from Poyo.ai's schemas yet",
	);
	expect(() => queued("schema drifted")).toThrow("No plain reason for flux-dev (schema drifted).");
});

test("every image row appears in exactly one picker group: Queue when any operation queues, else Review-only", () => {
	const picker = pickerRows(rows);
	const images = rows.filter((row) => row.media === "image");
	const listed = picker.filter((row) => row.media === "image");
	expect(new Set(listed.map(({ model }) => model)).size).toBe(listed.length);
	const shipped = images.length - listed.length;
	expect(shipped).toBeGreaterThanOrEqual(0);
	const queueGroup = listed.filter((row) => row.queue?.length);
	const reviewOnly = listed.filter((row) => !row.queue?.length);
	expect(queueGroup.length + reviewOnly.length).toBe(listed.length);
	// G6: 31 image rows are Review-only once bria-rmbg-3.0 queues (30 with Nano Banana 2.1), and
	// 29 once Seedream 5.0 Pro's text and edit queue on their model page; 30 with Nano Banana 3
	// (31c3c39), and 29 again once Nano Banana 3's docs page binds its one image (2026-12-10).
	expect(reviewOnly).toHaveLength(29);
});

test("a reference operation's refusals read plainly (G8b)", () => {
	const h3 = rows.find((row) => row.model === "h3-max");
	if (!h3) throw new Error("h3-max");
	const only = { ...h3, operations: ["reference-to-video"] };
	const refused = (reason: string) =>
		reviewOnlyReason(only, [{ model: "h3-max", operation: "reference-to-video", reason }]);
	// The image references class is G8b's own: the slice reason, not "options are not qualified".
	expect(refused("class not yet qualified: image references")).toBe(
		"Poyo.ai image references are not verified yet (G8b)",
	);
	expect(refused("reference role not quoted")).toBe(
		"Poyo.ai does not say which image each reference is",
	);
});
