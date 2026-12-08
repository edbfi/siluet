import { expect, test } from "bun:test";
import openapi from "../../../../scripts/media-catalog/sources/poyo-openapi-2026-11-26.json";
import { poyoAccessNote, toapisAccessNote } from "../media-catalog/eligibility";
import { d4Disclosure } from "../media-catalog/filtering";
import { queueRowFor, poyoQueueRows as queueRows } from "../media-catalog/image-queue";
import type { ImageQueueRow } from "../media-catalog/queue-row";
import { derivedWording, samePathSentence } from "./derived-review";

const poyo = (model: string) =>
	queueRows.find(
		(row) => row.key.model === model && row.key.operation === "text-to-image",
	) as ImageQueueRow;
/** The same ID as a ToAPIs row typed from its page, as G10a's descriptors build it. */
const asToapis = (row: ImageQueueRow, d4: ImageQueueRow["d4"]): ImageQueueRow => ({
	...row,
	key: { ...row.key, provider: "toapis", route: "POST /v1/images/generations" },
	d4,
	page: {
		accessed: "2026-12-04",
		sha256: "9b34e37d".padEnd(64, "0"),
	},
	saveBound: { mode: "pixels", maxPixels: 20_000_000 },
});

test("a ToAPIs row's Review names its page, its D4 wording and ToAPIs access; the Poyo.ai row of the same ID names Poyo.ai's", () => {
	const h3 = poyo("minimax-h3-image");
	const ofPoyo = derivedWording(h3);
	expect(ofPoyo.samePath).toBe(samePathSentence);
	expect(ofPoyo.access).toBe(poyoAccessNote);

	const open = derivedWording(asToapis(h3, { d4: "open-absent" }));
	expect(open.samePath).toBe(
		"minimax-h3-image is verified on ToAPIs for enum and boolean and integer and custom size and typed custom ratio options. Options from ToAPIs' model page read 2026-12-04 (9b34e37).",
	);
	expect(open.d4).toEqual([d4Disclosure("toapis")]);
	expect(open.access).toBe(toapisAccessNote);
	// A declared ToAPIs row binds no disclosure.
	expect(derivedWording(asToapis(h3, { d4: "declared" })).d4).toEqual([]);
});

test("a verified Poyo.ai representative's sentence never names the ToAPIs row of the same ID", () => {
	// qwen-image-2.1 is Poyo.ai's verified boolean and integer representative.
	const qwen = poyo("qwen-image-2.1");
	expect(derivedWording(qwen).samePath).toContain("qwen-image-2.1 is verified on Poyo.ai");
	expect(derivedWording(asToapis(qwen, { d4: "open-absent" })).samePath).not.toContain(
		"verified on Poyo.ai",
	);
});

test("ToAPIs Review binds the declared page's eligibility and the model's pricing scope", () => {
	const row = (model: string) => {
		const match = queueRowFor({
			provider: "toapis",
			model,
			route: "POST /v1/images/generations",
			operation: "text-to-image",
		});
		if (!match) throw new Error(model);
		return match;
	};
	const declared = derivedWording(row("doubao-seedream-5-0"));
	expect(declared.d4).toEqual([]);
	expect(declared.d4Notes?.[0]).toContain("eligible accounts and regions");
	const h3 = derivedWording(row("minimax-h3-image"), { size: "1536x1024" });
	expect(h3.d4Notes).toBeUndefined();
	expect(h3.promptNote).toBeUndefined();
	expect(
		derivedWording(row("minimax-h3-image"), { disable_prompt_enhanced: true }).promptNote,
	).toContain("4,096 tokens");
	for (const model of ["qwen-image-3.0", "qwen-image-3.0-pro"])
		expect(derivedWording(row(model)).promptNote).toContain("4,500 tokens");
	expect(h3.gallery).toContain("20,000,000 pixels");
	expect(h3.priceNotes).toEqual([
		"When available, estimates use ToAPIs’ advertised global-site rate.",
	]);
	expect(derivedWording(row("qwen-image-3.0")).priceNotes?.[1]).toContain("pricing region");
});

test("Kling Review discloses model limits without promising to check linked files", () => {
	const kling = queueRowFor({
		provider: "toapis",
		model: "kling-image-4.0",
		route: "POST /v1/images/generations",
		operation: "reference-image-edit",
	});
	if (!kling) throw new Error("Missing the ToAPIs Kling edit row.");
	const { edit, gallery } = derivedWording(kling);
	expect(edit?.order).toContain("@image_1, @image_2");
	expect(edit?.fileLimits).toEqual([
		"ToAPIs reference limits are up to 30 MB per image, at least 300 pixels per side, and a long-to-short side ratio up to 2.5:1.",
		"Siluet checks prepared local files. Check linked images against these limits before queuing.",
	]);
	expect(gallery).toContain(
		"8K is unavailable because ToAPIs does not document its output dimensions.",
	);
});

test("GPT-Image 2.6 Auto size follows the first reference", () => {
	const gpt = queueRowFor({
		provider: "toapis",
		model: "gpt-image-2.6-flare",
		route: "POST /v1/images/generations",
		operation: "reference-image-edit",
	});
	if (!gpt) throw new Error("Missing the ToAPIs GPT-Image 2.6 edit row.");
	expect(derivedWording(gpt).edit?.order).toContain(
		"With Auto size, the first reference sets the shape.",
	);
});

test("ToAPIs Review states observed billing only when the creator selects grounding", () => {
	const row = queueRowFor({
		provider: "toapis",
		model: "gemini-3.1-flash-image-preview",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	});
	if (!row) throw new Error("Missing the ToAPIs Gemini row");
	expect(derivedWording(row).priceNotes).toEqual([
		"When available, estimates use ToAPIs’ advertised global-site rate.",
	]);
	expect(derivedWording(row, { "metadata.grounding": "none" }).priceNotes).toEqual(
		derivedWording(row).priceNotes,
	);
	expect(derivedWording(row, { "metadata.grounding": "web" }).priceNotes).toContain(
		"ToAPIs bills $0.014 per executed search query. It reserves a deposit for up to 4 queries at submission and refunds unused queries at settlement.",
	);
});

test("Images above 1 adds the set's lines: order, each image's size, per-image limit, per-attempt transfer bound, short delivery and its refund", () => {
	const text = poyo("ideogram-v4.6");
	const edit = queueRowFor({
		provider: "poyo",
		model: "ideogram-v4.6-edit",
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	}) as ImageQueueRow;
	expect(derivedWording(text, { n: 1 }).images).toBeUndefined();
	expect(derivedWording(text, { n: 1 }).priceNotes).toBeUndefined();
	// A count above the field's maximum is the field's error, never a set.
	expect(derivedWording(text, { n: 12 }).images).toBeUndefined();
	expect(derivedWording(text, { n: 12 }).priceNotes).toBeUndefined();
	expect(derivedWording(text, { n: 8 }).images?.[0]).toStartWith("8 independent images");
	const sizes = new Map([
		[text, "Expected size of each image: about 2K, which the model picks at auto."],
		[
			edit,
			"Expected size of each image: the source image's geometry, which Poyo.ai keeps at auto.",
		],
	]);
	for (const [row, size] of sizes) {
		const wording = derivedWording(row, { n: 3, size: "auto" });
		expect(wording.images).toEqual([
			"3 independent images, in delivery order. Gallery saves them as one set by position.",
			size,
			"Each image saves on its own within the Gallery limit below. Each Save attempt downloads at most 240 MiB for the set: 3 × 80 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 3 images, and refunds each image it does not deliver.",
		]);
		expect(wording.priceNotes).toEqual(["The estimate assumes all 3 images are delivered."]);
	}
	// The documented size is stated apart from the billed tier: 1:1 is 512 × 512 but bills at 2K.
	const square = derivedWording(text, { n: 2, size: "1:1" });
	expect(square.images?.[1]).toBe("Expected size of each image: 512 × 512.");
	expect(square.tier).toBe("Poyo.ai bills this size at the 2K tier.");
	expect(derivedWording(text, { n: 2, size: "1:1 HD" }).images?.[1]).toBe(
		"Expected size of each image: 1024 × 1024.",
	);
	// An edit's auto keeps the source geometry, though its quote is a 4K ceiling.
	expect(derivedWording(edit, { n: 2, size: "auto" }).tier).toStartWith(
		"Poyo.ai prices auto from the source image's area",
	);
	// Both guides' "## Size" sections map every preset (ideogram-set.fixture.ts pins their digests).
	const presets = {
		"1:1": "512 × 512",
		"1:1 HD": "1024 × 1024",
		"4:3": "1024 × 768",
		"3:4": "768 × 1024",
		"16:9": "1024 × 576",
		"9:16": "576 × 1024",
	};
	for (const row of [text, edit])
		for (const [size, pixels] of Object.entries(presets))
			expect(derivedWording(row, { n: 2, size }).images?.[1]).toBe(
				`Expected size of each image: ${pixels}.`,
			);
	expect(derivedWording(text, { n: 2, size: "2048x1024" }).images?.[1]).toBe(
		"Expected size of each image: 2048 × 1024.",
	);
	// Where no refund is documented, Review says so.
	const unrefunded = { ...text, price: { ...text.price, dims: text.price?.dims ?? [], count: {} } };
	expect(derivedWording(unrefunded, { n: 2 }).images?.[3]).toBe(
		"Poyo.ai may deliver fewer than 2 images. A refund for an image it does not deliver is not documented.",
	);
	// A row without Images never states a set, whatever its options hold.
	expect(derivedWording(poyo("flux-dev"), { n: 2 }).images).toBeUndefined();
});

test("the pinned REST schema agrees with the guides on each Ideogram 4.6 size it states", () => {
	const size = (model: string) => {
		const { input } = (openapi.models as Record<string, { input: string }>)[model];
		const schema = (openapi.schemas as Record<string, { properties: object }>)[input];
		return (schema.properties as { size: { description: string } }).size.description;
	};
	expect(size("ideogram-v4.6")).toStartWith(
		"auto (default; the model picks about 2K), 1:1 (512x512), 1:1 HD (1024x1024), 4:3, 3:4, 16:9, 9:16,",
	);
	expect(size("ideogram-v4.6-edit")).toStartWith(
		"auto (default) keeps the source geometry. 1:1, 1:1 HD, 4:3, 3:4, 16:9, 9:16,",
	);
});
