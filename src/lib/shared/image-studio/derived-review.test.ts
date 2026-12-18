import { expect, test } from "bun:test";
import openapi from "../../../../scripts/media-catalog/sources/poyo-openapi-2026-12-18.json";
import { priorOfficialText } from "../../../../tests/fixtures/toapis-nano-official";
import { d4Disclosure } from "../media-catalog/filtering";
import { geminiOutput } from "../media-catalog/gemini-output";
import { geminiThinking } from "../media-catalog/gemini-thinking";
import { queueRowFor, poyoQueueRows as queueRows } from "../media-catalog/image-queue";
import type { ImageQueueRow } from "../media-catalog/queue-row";
import { poyoAccessNote, toapisAccessNote } from "../media-catalog/review-evidence";
import { derivedWording, reviewGuidance, samePathSentence } from "./catalog-review";
import { chooseOption, createDerivedDraft, fieldLabel, resetAnnouncement } from "./derived";
import { largeGalleryStatement, refusedValues, statedOutput } from "./derived-review";
import { briaWebpKey, qwenWebpKey } from "./local-webp";
import { buildToapisDerivedTemplate } from "./toapis-derived";

const poyo = (model: string) =>
	queueRows.find(
		(row) => row.key.model === model && row.key.operation === "text-to-image",
	) as ImageQueueRow;
const toapisRow = (
	model: string,
	operation: "text-to-image" | "reference-image-edit" = "text-to-image",
) => {
	const row = queueRowFor({
		provider: "toapis",
		model,
		route: "POST /v1/images/generations",
		operation,
	});
	if (!row) throw new Error(`Missing the ToAPIs ${model} row`);
	return row;
};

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
		"minimax-h3-image is verified on ToAPIs for enum and boolean and integer and custom size and typed custom ratio and more than one output options. Options from ToAPIs' model page read 2026-12-04 (9b34e37).",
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

test("Bria's verification statement follows the local input class", () => {
	const row = queueRowFor(briaWebpKey);
	if (!row) throw new Error("Missing the Bria background-removal row.");
	expect(derivedWording(row, {}, 1, true).samePath).toStartWith(
		"bria-rmbg-3.0 is verified on Poyo.ai for local GIF using recording-provider fixtures.",
	);
	expect(derivedWording(row, {}, 1).samePath).toStartWith(
		"bria-rmbg-3.0 is verified on Poyo.ai for local WebP.",
	);
});

test("Qwen Review names the class verified on each operation with recording-provider fixtures", () => {
	const edit = queueRowFor(qwenWebpKey);
	if (!edit) throw new Error("Missing the ToAPIs Qwen edit row.");
	expect(derivedWording(edit).samePath).toStartWith(
		"qwen-image-3.0 is verified on ToAPIs for local WebP using recording-provider fixtures.",
	);
	const text = queueRowFor({ ...qwenWebpKey, operation: "text-to-image" });
	if (!text) throw new Error("Missing the ToAPIs Qwen text row.");
	expect(derivedWording(text).samePath).toStartWith(
		"qwen-image-3.0 is verified on ToAPIs for free text options using recording-provider fixtures.",
	);
	for (const operation of ["text-to-image", "reference-image-edit"] as const) {
		const key = { ...qwenWebpKey, model: "qwen-image-3.0-pro", operation };
		const row = queueRowFor(key);
		if (!row) throw new Error(`Missing the ToAPIs ${key.model} ${key.operation} row.`);
		expect(derivedWording(row).samePath).not.toContain("recording-provider fixtures");
	}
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
	for (const model of ["doubao-seedream-5-0", "doubao-seedream-5-0-lite"]) {
		const declared = derivedWording(row(model));
		expect(declared.d4).toEqual([]);
		expect(declared.d4Notes?.[0]).toContain("eligible accounts and regions");
	}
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
	const { edit } = derivedWording(kling);
	expect(edit?.order).toContain("@image_1, @image_2");
	expect(edit?.fileLimits).toEqual([
		"ToAPIs reference limits are up to 30 MB per image, at least 300 pixels per side, and a long-to-short side ratio up to 2.5:1.",
		"Siluet checks prepared local files. Check linked images against these limits before queuing.",
	]);
});

test("ToAPIs keeps 8K held on standard Gallery operations for both text and edits", () => {
	for (const model of ["gemini-nano-banana-3", "kling-image-4.0"]) {
		for (const operation of ["text-to-image", "reference-image-edit"] as const) {
			const row = toapisRow(model, operation);
			const wording = derivedWording(row, createDerivedDraft(row).options);
			expect(wording.gallery).toStartWith(
				"8K is unavailable. Under the standard limit for this operation, Gallery saves images up to 20 megapixels.",
			);
			expect(wording.images).toBeUndefined();
		}
	}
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

test("Nano Banana 3 Official states PNG only for a sent transparent background", () => {
	const row = priorOfficialText();
	const draft = createDerivedDraft(row, "Morning light");
	for (const background of ["transparent", "auto", "opaque"] as const) {
		const { body } = buildToapisDerivedTemplate(row, {
			...draft,
			options: { ...draft.options, background },
		});
		expect(statedOutput(row, body)).toBe(background === "transparent" ? "png" : undefined);
	}
	const withoutBackground = {
		...row,
		fields: row.fields.filter(({ wire }) => wire !== "background"),
	};
	expect(statedOutput(withoutBackground, { background: "transparent" })).toBeUndefined();
	expect(statedOutput(row, { metadata: { background: "transparent" } })).toBeUndefined();
});

test("transparent background does not imply PNG on an unrelated image row", () => {
	const row = toapisRow("gemini-nano-banana-2.1-official");
	expect(statedOutput(row, { background: "transparent" })).toBeUndefined();
	expect(statedOutput({ ...row, expected: "webp" }, { background: "transparent" })).toBe("webp");
});

test("Gemini thinking controls let the latest choice replace even zero or unfinished input", () => {
	const row = toapisRow("gemini-3.1-flash-image-official");
	const { level, budget } = geminiThinking;
	const { options } = createDerivedDraft(row);
	expect(fieldLabel(level)).toBe("thinking level");
	expect(fieldLabel(budget)).toBe("thinking budget");
	expect(options[level]).toBeUndefined();
	expect(options[budget]).toBeUndefined();
	const chosen = chooseOption(row, options, level, "HIGH");
	expect(refusedValues(row, chosen.options)[budget]).toBeUndefined();
	for (const text of [0, "0.", "-", "9007199254740993"]) {
		const entered = chooseOption(row, chosen.options, budget, text);
		expect(entered.options).toEqual({ ...options, [budget]: text });
		if (typeof text === "string")
			expect(derivedWording(row, entered.options).thinking).toBeUndefined();
		expect(entered.changes.map(resetAnnouncement)).toEqual([
			"Thinking level cleared. Siluet sends only one thinking setting.",
		]);
		expect(refusedValues(row, entered.options)[level]).toBeUndefined();
		const switched = chooseOption(row, entered.options, level, "MINIMAL");
		expect(switched.options).toEqual({ ...options, [level]: "MINIMAL" });
		expect(switched.changes.map(resetAnnouncement)).toEqual([
			"Thinking budget cleared. Siluet sends only one thinking setting.",
		]);
		expect(chooseOption(row, switched.options, level, undefined).options).toEqual(options);
		expect(chooseOption(row, entered.options, budget, undefined).options).toEqual(options);
	}
});

test("Gemini Official Review binds thinking or omission once on all six operations", () => {
	const { level, budget } = geminiThinking;
	const flash = "gemini-3.1-flash-image-official";
	for (const model of [flash, "gemini-3-pro-image-official", "gemini-nano-banana-2.1-official"]) {
		for (const operation of ["text-to-image", "reference-image-edit"] as const) {
			const row = toapisRow(model, operation);
			const { options } = createDerivedDraft(row);
			const start = derivedWording(row, options);
			expect(start.thinking).toBe(
				"The model chooses how much to think. ToAPIs states no exact default.",
			);
			expect(start.defaults?.join(" ") ?? "").not.toContain("Thinking");
			expect(start.samePath).toContain(`${model} page`);
			expect(start.samePath).toContain(flash);
			expect(start.samePath).toContain("thinking");
			if (model === flash) expect(start.samePath).toContain("MINIMAL and HIGH");
			if (model.includes("-pro-")) expect(start.samePath).toContain("primarily uses LOW and HIGH");
			const { help } = reviewGuidance(row);
			expect(help[level]).toContain("recommends");
			expect(help[budget]).toMatch(/Legacy.*0 to 24,576/);
			for (const value of model === flash
				? ["MINIMAL", "HIGH"]
				: ["MINIMAL", "LOW", "MEDIUM", "HIGH"])
				expect(derivedWording(row, { ...options, [level]: value }).thinking).toBe(
					`Thinking level set to ${value}.`,
				);
			for (const count of [0, 1, 24576])
				expect(derivedWording(row, { ...options, [budget]: count }).thinking).toBe(
					`Legacy thinking budget set to ${count} token${count === 1 ? "" : "s"}.`,
				);
		}
	}
	for (const model of ["gemini-2.5-flash-image-official", "gemini-nano-banana-3"])
		expect(derivedWording(toapisRow(model)).thinking).toBeUndefined();
});

test("Gemini Official Review binds only the requested format and applicable JPEG quality", () => {
	const representative = "gemini-3.1-flash-image-official";
	for (const model of [
		representative,
		"gemini-2.5-flash-image-official",
		"gemini-3-pro-image-official",
		"gemini-nano-banana-2.1-official",
	]) {
		for (const operation of ["text-to-image", "reference-image-edit"] as const) {
			const row = toapisRow(model, operation);
			const draft = createDerivedDraft(row);
			const start = derivedWording(row, draft.options);
			expect(start.output).toEqual({ mime: "image/png" });
			expect(start.samePath).toContain(row.page?.sha256.slice(0, 7) ?? "missing page");
			expect(start.samePath).toContain(representative);
			expect(start.samePath).toContain("recording-provider fixtures");
			expect(start.samePath).toContain("ToAPIs acceptance is unverified.");
			expect(reviewGuidance(row).help[geminiOutput.quality]).toContain("0 to 100");
			const jpeg = { ...draft.options, [geminiOutput.mime]: "image/jpeg" };
			expect(derivedWording(row, jpeg).output).toEqual({
				mime: "image/jpeg",
				quality: "JPEG quality left out: model default undocumented.",
			});
			for (const quality of [0, 100]) {
				expect(derivedWording(row, { ...jpeg, [geminiOutput.quality]: quality }).output).toEqual({
					mime: "image/jpeg",
					quality: `JPEG quality set to ${quality}.`,
				});
			}
			expect(derivedWording(row, { [geminiOutput.mime]: "image/webp" }).output).toEqual({
				mime: "image/webp",
			});
		}
	}
	expect(derivedWording(toapisRow("gemini-nano-banana-3")).output).toBeUndefined();
});

test("Nano Banana 3 Standard explains Auto on edits", () => {
	const row = toapisRow("gemini-nano-banana-3", "reference-image-edit");
	expect(derivedWording(row, { size: "auto" }).edit?.order).toContain(
		"ToAPIs offers automatic aspect ratio matching at Auto size.",
	);
	expect(derivedWording(row, { size: "16:9" }).edit?.order).not.toContain("Auto size");
});

test("Nano Banana 3 Standard explains search only when enabled", () => {
	const row = toapisRow("gemini-nano-banana-3");
	const off = derivedWording(row, createDerivedDraft(row).options);
	const on = derivedWording(row, { "metadata.grounding": "image" });
	expect(on.priceNotes).toEqual([
		...(off.priceNotes ?? []),
		"On Standard, ToAPIs adds no surcharge for search and returns no citation links.",
	]);
});

test("the historical Nano Banana 3 Official offer explains token settlement, delivery risk and the separate grounding deposit", () => {
	const row = priorOfficialText();
	const off = derivedWording(row, { "metadata.grounding": "none" });
	expect(off.priceNotes).toContain(
		"ToAPIs reserves a deposit at submission and settles the charge based on actual token usage.",
	);
	expect(off.priceNotes?.join(" ")).not.toContain("queries");
	expect(off.gallery).toContain("Gallery saves one verified image");
	expect(off.gallery).toContain(
		"If several arrive, ToAPIs can still charge you and Gallery saves none. Siluet won’t download them or resubmit automatically. Jobs keeps the result status and billing.",
	);
	expect(off.gallery).toContain("8K is unavailable");
	const on = derivedWording(row, { "metadata.grounding": "web" });
	expect(on.priceNotes?.join(" ")).toContain("$0.014 per executed search query");
	expect(on.priceNotes?.join(" ")).toContain("up to 4 queries");
});

const groundingDeposit =
	"It reserves a deposit for up to 4 queries at submission and refunds unused queries at settlement.";

test("ToAPIs Review states observed billing only when the creator selects grounding", () => {
	const row = toapisRow("gemini-3.1-flash-image-official");
	expect(derivedWording(row).priceNotes).toEqual([
		"When available, estimates use ToAPIs’ advertised global-site rate.",
	]);
	expect(derivedWording(row, { "metadata.grounding": "none" }).priceNotes).toEqual(
		derivedWording(row).priceNotes,
	);
	expect(derivedWording(row, { "metadata.grounding": "web" }).priceNotes).toContain(
		`ToAPIs' public model guide lists $0.014 per executed search query; your account's rate may differ. ${groundingDeposit}`,
	);
});

test("Gemini 3.1 Flash preview grounding names no rate: since 2026-12-09 no public source states one", () => {
	const notes = derivedWording(toapisRow("gemini-3.1-flash-image-preview"), {
		"metadata.grounding": "web",
	}).priceNotes;
	expect(notes).toContain(
		`ToAPIs bills each executed search query but publishes no rate for this model. ${groundingDeposit}`,
	);
	expect(notes?.join(" ")).not.toContain("$");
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
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 240 MiB for the set: 3 × 80 MiB. Save may retry a failed download.",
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

test("GPT Images above 1 states the set without an estimate: ratios without pixels, GPT Image 1.5's exact sizes, no refund (S4)", () => {
	const route = "POST /api/generate/submit";
	const of = (model: string, operation: "text-to-image" | "reference-image-edit") =>
		queueRowFor({ provider: "poyo", model, route, operation }) as ImageQueueRow;
	const rows = [
		[of("gpt-4o-image", "text-to-image"), "1:1"],
		[of("gpt-4o-image", "reference-image-edit"), "1:1"],
		[of("gpt-4o-image-edit", "reference-image-edit"), "1:1"],
		[of("gpt-image-1.5", "text-to-image"), "1024x1536"],
		[of("gpt-image-1.5", "reference-image-edit"), "1024x1536"],
		[of("gpt-image-1.5-edit", "reference-image-edit"), "1024x1536"],
	] as const;
	for (const [row, preselected] of rows) {
		const size = row.fields.find(({ wire }) => wire === "size");
		expect([row.key.model, size?.preselect]).toEqual([row.key.model, preselected]);
		expect(derivedWording(row, { n: 1, size: preselected }).images).toBeUndefined();
		expect(derivedWording(row, { n: 5, size: preselected }).images).toBeUndefined();
		const wording = derivedWording(row, { n: 4, size: preselected });
		expect(wording.images).toEqual([
			"4 independent images, in delivery order. Gallery saves them as one set by position.",
			preselected === "1:1" ? "Each image uses 1:1." : "Expected size of each image: 1024 × 1536.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 320 MiB for the set: 4 × 80 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 4 images. A refund for an image it does not deliver is not documented.",
		]);
		// A fixed per-request rate never reads `n`: there is no estimate for N to assume anything of.
		expect(wording.priceNotes).toBeUndefined();
	}
	// `gpt-image-1.5.md:7, 23`: each value is the output's own pixels.
	for (const size of ["1024x1024", "1536x1024"])
		expect(derivedWording(rows[3][0], { n: 2, size }).images?.[1]).toBe(
			`Expected size of each image: ${size.replace("x", " × ")}.`,
		);
	for (const size of ["2:3", "3:2"])
		expect(derivedWording(rows[0][0], { n: 2, size }).images?.[1]).toBe(`Each image uses ${size}.`);
});

test("Kling 4.0's independent images state each tier's documented example, the 8K profile's bound and no refund", () => {
	const key = (operation: "text-to-image" | "reference-image-edit") =>
		({
			provider: "poyo",
			model: "kling-4.0-image",
			route: "POST /api/generate/submit",
			operation,
		}) as const;
	for (const operation of ["text-to-image", "reference-image-edit"] as const) {
		const row = queueRowFor(key(operation)) as ImageQueueRow;
		const wording = derivedWording(row, { n: 9, resolution: "8K", size: "1:1" });
		expect(wording.images).toEqual([
			"9 independent images, in delivery order. Gallery saves them as one set by position.",
			"Poyo.ai’s 8K example at 1:1 is 8192 × 8192.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 2313 MiB for the set: 9 × 257 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 9 images. A refund for an image it does not deliver is not documented.",
		]);
		expect(wording.gallery).toBe(largeGalleryStatement);
		expect(wording.priceNotes).toEqual([
			...(operation === "reference-image-edit"
				? [
						"Poyo.ai expects PNG output. Each ordinary image and each element adds one credit per request, regardless of the number of views.",
					]
				: []),
			"The estimate assumes all 9 images are delivered.",
		]);
		// `kling-4-0-image.md:58–62`: one example per tier; every other pair names ratio and tier.
		const automatic =
			operation === "reference-image-edit" ? "the prompt and reference images" : "the prompt";
		for (const [options, line] of [
			[{ resolution: "2K", size: "1:1" }, "Poyo.ai’s 2K example at 1:1 is 2048 × 2048."],
			[{ resolution: "4K", size: "16:9" }, "Poyo.ai’s 4K example at 16:9 is 5440 × 3072."],
			[{ resolution: "8K", size: "16:9" }, "Each image uses 16:9 at the 8K tier."],
			[
				{ resolution: "2K", size: "auto" },
				`At 2K, Poyo.ai chooses the ratio automatically from ${automatic}.`,
			],
		] as const)
			expect(derivedWording(row, { n: 2, ...options }, row.references ? 1 : 0).images?.[1]).toBe(
				line,
			);
		for (const [size, line] of [
			["16:9", "You selected 16:9 at the 8K tier."],
			["auto", `At 8K, Poyo.ai chooses the ratio automatically from ${automatic}.`],
		]) {
			const single = derivedWording(row, { size, resolution: "8K" }, row.references ? 1 : 0);
			expect(single.images).toBeUndefined();
			expect(single.gallery).toBe(`${line} ${largeGalleryStatement}`);
		}
		// 10 belongs to the series: no independent set names it.
		expect(derivedWording(row, { n: 10 }).images).toBeUndefined();
		expect(derivedWording(row, { n: 1 }).images).toBeUndefined();
	}
});

test("Seedream Images above 1 state the set without an estimate: a tier or ratio without pixels, and Seedream 4's partial refund (S5)", () => {
	const route = "POST /api/generate/submit";
	const of = (model: string, operation: "text-to-image" | "reference-image-edit") =>
		queueRowFor({ provider: "poyo", model, route, operation }) as ImageQueueRow;
	const rows = [
		[of("seedream-4", "text-to-image"), 15, "1:1 at the 4K tier"],
		[of("seedream-4-edit", "reference-image-edit"), 15, "1:1 at the 4K tier"],
		[of("seedream-4.5", "text-to-image"), 6, "the 4K tier"],
		[of("seedream-4.5-edit", "reference-image-edit"), 6, "the 4K tier"],
		[of("seedream-5.0-lite", "text-to-image"), 15, "the 3K tier"],
		[of("seedream-5.0-lite-edit", "reference-image-edit"), 15, "the 3K tier"],
	] as const;
	for (const [row, max, size] of rows) {
		const options = Object.fromEntries(row.fields.map((field) => [field.wire, field.preselect]));
		expect(derivedWording(row, { ...options, n: 1 }).images).toBeUndefined();
		expect(derivedWording(row, { ...options, n: max + 1 }).images).toBeUndefined();
		const wording = derivedWording(row, { ...options, n: max });
		expect(wording.images).toEqual([
			`${max} independent images, in delivery order. Gallery saves them as one set by position.`,
			`Each image uses ${size}.`,
			`Each image saves on its own within the Gallery limit. Each Save attempt downloads at most ${max * 80} MiB for the set: ${max} × 80 MiB. Save may retry a failed download.`,
			// `seedream-4.md:189–191`: "partially refunded if the final number of generated images is
			// smaller". Seedream 4.5 and 5.0 Lite say only that credits "are pre-deducted".
			row.key.model.startsWith("seedream-4.5") || row.key.model.startsWith("seedream-5")
				? `Poyo.ai may deliver fewer than ${max} images. A refund for an image it does not deliver is not documented.`
				: `Poyo.ai may deliver fewer than ${max} images. It documents a partial refund when it generates fewer, but not the amount.`,
		]);
		// A fixed per-request rate never reads `n`: there is no estimate for N to assume anything of.
		expect(wording.priceNotes).toBeUndefined();
	}
	// `seedream-4.md:26`: the Seedream 4 edit's references and images share a total of 15, so with
	// one reference 15 images fail Images and Review names no set; 14 pass. Other rows state none.
	const options = Object.fromEntries(
		rows[1][0].fields.map((field) => [field.wire, field.preselect]),
	);
	expect(derivedWording(rows[1][0], { ...options, n: 15 }, 1).images).toBeUndefined();
	expect(derivedWording(rows[1][0], { ...options, n: 14 }, 1).images?.[0]).toStartWith(
		"14 independent images",
	);
	expect(derivedWording(rows[5][0], { ...options, n: 15 }, 10).images?.[0]).toStartWith(
		"15 independent images",
	);
	// A ratio names no tier on Seedream 4.5 and 5.0 Lite; Seedream 4 names both.
	expect(derivedWording(rows[2][0], { size: "16:9", n: 2 }).images?.[1]).toBe(
		"Each image uses 16:9.",
	);
	expect(derivedWording(rows[0][0], { size: "16:9", resolution: "2K", n: 2 }).images?.[1]).toBe(
		"Each image uses 16:9 at the 2K tier.",
	);
});

test("Kling O Images above 1 names each ratio at its tier without pixels, the standard bound and no refund (S6)", () => {
	const route = "POST /api/generate/submit";
	const of = (model: string, operation: "text-to-image" | "reference-image-edit") =>
		queueRowFor({ provider: "poyo", model, route, operation }) as ImageQueueRow;
	const rows = [
		[of("kling-o1-image-edit", "reference-image-edit"), "auto", "2K"],
		[of("kling-o3-image", "text-to-image"), "16:9", "4K"],
		[of("kling-o3-image-edit", "reference-image-edit"), "16:9", "4K"],
	] as const;
	for (const [row, size, resolution] of rows) {
		const preselected = { size, resolution, output_format: "png" };
		expect(createDerivedDraft(row).options).toEqual({ ...preselected, n: 1 });
		expect(derivedWording(row, { ...preselected, n: 1 }).images).toBeUndefined();
		expect(derivedWording(row, { ...preselected, n: 10 }).images).toBeUndefined();
		const wording = derivedWording(row, { ...preselected, n: 9 });
		expect(wording.images).toEqual([
			"9 independent images, in delivery order. Gallery saves them as one set by position.",
			size === "auto"
				? `Each image uses an automatic ratio at the ${resolution} tier.`
				: `Each image uses ${size} at the ${resolution} tier.`,
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 720 MiB for the set: 9 × 80 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 9 images. A refund for an image it does not deliver is not documented.",
		]);
		// A per-request tier rate never reads `n`: there is no estimate for N to assume anything of.
		expect(wording.priceNotes).toBeUndefined();
		expect(derivedWording(row, { size: "1:1", resolution: "1K", n: 2 }).images?.[1]).toBe(
			"Each image uses 1:1 at the 1K tier.",
		);
	}
	// `auto` is not a ratio: the O1 edit preselects it and the O3 edit offers it, and neither page
	// says which ratio it picks.
	for (const [row] of [rows[0], rows[2]])
		expect(derivedWording(row, { size: "auto", resolution: "1K", n: 2 }).images?.[1]).toBe(
			"Each image uses an automatic ratio at the 1K tier.",
		);
});

test("Wan 2.7 single images and sets state the selected size, the standard bound and no refund (S7)", () => {
	const route = "POST /api/generate/submit";
	const of = (model: string, operation: "text-to-image" | "reference-image-edit") =>
		queueRowFor({ provider: "poyo", model, route, operation }) as ImageQueueRow;
	for (const model of ["wan-2.7-image", "wan-2.7-image-pro"]) {
		const input = (openapi.models as Record<string, { input: string }>)[model].input;
		const schema = (
			openapi.schemas as Record<string, { description?: string; properties: object }>
		)[input];
		expect(schema.description).toContain(
			"When `image_urls` is present, the request is routed to edit mode automatically.",
		);
		expect(schema.properties).toMatchObject({ size: { default: "1024x1024" } });
		for (const operation of ["text-to-image", "reference-image-edit"] as const) {
			const row = of(model, operation);
			const single = derivedWording(row, { n: 1, size: "1024x1024" });
			expect(single.images).toBeUndefined();
			expect(single.gallery).toContain("Selected size: 1024 × 1024.");
			expect(derivedWording(row, { n: 5, size: "512x512" }).images).toBeUndefined();
			const wording = derivedWording(
				row,
				{ n: 4, size: "768x1024" },
				operation === "text-to-image" ? 0 : 4,
			);
			expect(wording.images).toEqual([
				"4 independent images, in delivery order. Gallery saves them as one set by position.",
				"Expected size of each image: 768 × 1024.",
				"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 320 MiB for the set: 4 × 80 MiB. Save may retry a failed download.",
				"Poyo.ai may deliver fewer than 4 images. A refund for an image it does not deliver is not documented.",
			]);
			// A fixed per-request rate never reads `n`: there is no estimate for N to assume anything of.
			expect(wording.priceNotes).toBeUndefined();
		}
	}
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

test("S2's Images rows state each image's documented size, the transfer bound and no documented refund", () => {
	const edit = (model: string) =>
		queueRowFor({
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation: "reference-image-edit",
		}) as ImageQueueRow;
	const grokEdit = queueRowFor({
		provider: "poyo",
		model: "grok-imagine-image-2.0",
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	}) as ImageQueueRow;
	const noRefund = (n: number) =>
		`Poyo.ai may deliver fewer than ${n} images. A refund for an image it does not deliver is not documented.`;
	const size = (row: ImageQueueRow, options: Record<string, unknown>) =>
		derivedWording(row, { n: 2, ...options }).images?.[1];
	// `flux-3-klein.md:59`: the resolution sets the long edge to 1024, 2048 or 4096 pixels; the
	// short edge follows the ratio, rounded to the nearest multiple of 16. Both modes.
	for (const row of [poyo("flux-3-klein"), edit("flux-3-klein-edit")]) {
		expect(derivedWording(row, { n: 4, size: "1:1", resolution: "4K" }).images).toEqual([
			"4 independent images, in delivery order. Gallery saves them as one set by position.",
			"Expected size of each image: 4096 × 4096.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 320 MiB for the set: 4 × 80 MiB. Save may retry a failed download.",
			noRefund(4),
		]);
		expect(size(row, { size: "3:2", resolution: "1K" })).toBe(
			"Expected size of each image: 1024 × 688.",
		);
		expect(size(row, { size: "2:3", resolution: "2K" })).toBe(
			"Expected size of each image: 1360 × 2048.",
		);
		expect(size(row, { size: "4:3", resolution: "1K" })).toBe(
			"Expected size of each image: 1024 × 768.",
		);
		expect(size(row, { size: "9:16", resolution: "4K" })).toBe(
			"Expected size of each image: 2304 × 4096.",
		);
		expect(size(row, { size: "1536x1024", resolution: "2K" })).toBe(
			"Expected size of each image: 1536 × 1024.",
		);
		expect(derivedWording(row, { n: 5, size: "1:1", resolution: "1K" }).images).toBeUndefined();
	}
	// Grok Imagine 2.0 names a ratio and a tier, never pixels (`grok-imagine-image-2-0.md:155–172`).
	for (const row of [poyo("grok-imagine-image-2.0"), grokEdit]) {
		const wording = derivedWording(row, { n: 3, aspect_ratio: "16:9", resolution: "2K" });
		expect(wording.images).toEqual([
			"3 independent images, in delivery order. Gallery saves them as one set by position.",
			"Each image uses 16:9 at the 2K tier.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 240 MiB for the set: 3 × 80 MiB. Save may retry a failed download.",
			noRefund(3),
		]);
		expect(wording.priceNotes).toEqual(["The estimate assumes all 3 images are delivered."]);
	}
	// Ideogram 4.5 lists exact sizes but no preset's pixels; the edit's auto keeps the source size
	// (`ideogram-v4-5.md:41–45`).
	const text = poyo("ideogram-v4.5");
	expect(derivedWording(text, { n: 8, size: "2048x2048" }).images).toEqual([
		"8 independent images, in delivery order. Gallery saves them as one set by position.",
		"Expected size of each image: 2048 × 2048.",
		"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 640 MiB for the set: 8 × 80 MiB. Save may retry a failed download.",
		noRefund(8),
	]);
	expect(size(text, { size: "1:1 HD" })).toBe("Each image uses 1:1 HD.");
	const ideogramEdit = edit("ideogram-v4.5-edit");
	expect(size(ideogramEdit, { size: "auto" })).toBe(
		"Expected size of each image: the source image's size, which Poyo.ai keeps at auto.",
	);
	expect(size(ideogramEdit, { size: "16:9" })).toBe("Each image uses 16:9.");
	expect(size(ideogramEdit, { size: "1024x2048" })).toBe(
		"Expected size of each image: 1024 × 2048.",
	);
	expect(derivedWording(ideogramEdit, { n: 9, size: "auto" }).images).toBeUndefined();
});

test("ToAPIs sets use exact pixels, the selected ratio and tier, or automatic sizing", () => {
	for (const model of [
		"minimax-h3-image",
		"gpt-image-2.6-flare-official",
		"gpt-image-2.6-sunburst-official",
	]) {
		const row = queueRowFor({
			provider: "toapis",
			model,
			route: "POST /v1/images/generations",
			operation: "text-to-image",
		});
		if (!row) throw new Error(model);
		const start = createDerivedDraft(row, "Lanterns").options;
		expect([model, derivedWording(row, { ...start, n: 3, size: "1536x1024" }).images?.[1]]).toEqual(
			[model, "Expected size of each image: 1536 × 1024."],
		);
		expect([model, derivedWording(row, { ...start, n: 3 }).images?.[1]]).toEqual([
			model,
			model === "minimax-h3-image"
				? "Each image uses an automatic ratio at the 4K tier."
				: "Each image uses automatic sizing at the 4K tier.",
		]);
	}
});

test("ToAPIs fixed ratios use the operation’s own field, including H3 with size omitted or auto", () => {
	for (const [model, options] of [
		["minimax-h3-image", { aspect_ratio: "4:3", resolution: "2K" }],
		["minimax-h3-image", { size: "auto", aspect_ratio: "4:3", resolution: "2K" }],
		["kling-image-4.0", { aspect_ratio: "4:3", resolution: "2K" }],
		["gpt-image-2.6-flare-official", { size: "4:3", resolution: "2k" }],
	] as const) {
		const row = toapisRow(model, "reference-image-edit");
		const start = createDerivedDraft(row, "Moss");
		const selected = { ...start.options, ...options, n: 2 };
		expect(derivedWording(row, selected, 1).images?.[1]).toBe(
			"Each image uses 4:3 at the 2K tier.",
		);
	}
});

const sequentialModels = [
	"doubao-seedream-4-0",
	"doubao-seedream-4-5",
	"doubao-seedream-5-0",
	"doubao-seedream-5-0-lite",
];
const seedreamSet = (model: string) => {
	const row = queueRowFor({
		provider: "toapis",
		model,
		route: "POST /v1/images/generations",
		operation: "sequential-image-set",
	});
	if (!row) throw new Error(model);
	return { row, start: createDerivedDraft(row, "Orchard").options };
};

test("a Seedream sequential set is a series in delivery order, the only order Siluet can verify (T3)", () => {
	for (const model of sequentialModels) {
		const { row, start } = seedreamSet(model);
		expect([model, derivedWording(row, { ...start, n: 3 }).images?.[0]]).toEqual([
			model,
			"A series of 3 images, in delivery order. Gallery saves them as one set by position.",
		]);
	}
});

test("a Seedream sequential set states the sizes its page lists for 1:1 and 16:9, and no others (T3)", () => {
	const size = (model: string, options: Record<string, unknown>) => {
		const { row, start } = seedreamSet(model);
		return derivedWording(row, { ...start, n: 2, ...options }).images?.[1];
	};
	const expected = (width: number, height: number) =>
		`Listed reference size of each image: ${width} × ${height}.`;
	// The composer's start: 1:1 at the largest tier.
	expect(size("doubao-seedream-4-0", {})).toBe(expected(4096, 4096));
	expect(size("doubao-seedream-4-5", {})).toBe(expected(4096, 4096));
	expect(size("doubao-seedream-5-0", {})).toBe(expected(3072, 3072));
	expect(size("doubao-seedream-5-0-lite", {})).toBe(expected(3072, 3072));
	// `seedream-4.0.md:138–142` and `seedream-4.5.md:138–141`; `seedream-5.0.md:140–143`.
	for (const [model, resolution, ratio, width, height] of [
		["doubao-seedream-4-0", "1K", "1:1", 1024, 1024],
		["doubao-seedream-4-0", "1K", "16:9", 1280, 720],
		["doubao-seedream-4-0", "2K", "16:9", 2560, 1440],
		["doubao-seedream-4-0", "4K", "16:9", 5404, 3040],
		["doubao-seedream-4-5", "2K", "1:1", 2048, 2048],
		["doubao-seedream-4-5", "4K", "16:9", 5404, 3040],
		["doubao-seedream-5-0", "2K", "1:1", 2048, 2048],
		["doubao-seedream-5-0", "2K", "16:9", 2848, 1600],
		["doubao-seedream-5-0", "3K", "16:9", 4096, 2304],
		["doubao-seedream-5-0-lite", "2K", "16:9", 2848, 1600],
		["doubao-seedream-5-0-lite", "3K", "16:9", 4096, 2304],
	] as const)
		expect([
			model,
			resolution,
			ratio,
			size(model, { "metadata.resolution": resolution, size: ratio }),
		]).toEqual([model, resolution, ratio, expected(width, height)]);
	// Other ratios, and a size keyword without a resolution, are not listed.

	expect(size("doubao-seedream-4-0", { size: "4:3" })).toBe("Each image uses 4:3 at the 4K tier.");
	const { "metadata.resolution": _tier, ...keyword } = seedreamSet("doubao-seedream-4-0").start;
	expect(
		derivedWording(seedreamSet("doubao-seedream-4-0").row, { ...keyword, n: 2, size: "2K" })
			.images?.[1],
	).toBe("Each image uses the 2K tier.");
});

test("Seedream 4.0 verifies the sequential set and 4.5 text verifies prompt optimization", () => {
	expect(derivedWording(seedreamSet("doubao-seedream-4-0").row).samePath).toEndWith(
		" This sequential set is fixture-verified on ToAPIs.",
	);
	for (const model of ["doubao-seedream-4-5", "doubao-seedream-5-0", "doubao-seedream-5-0-lite"])
		expect([model, derivedWording(seedreamSet(model).row).samePath]).toEqual([
			model,
			expect.stringMatching(
				/ Same request path as doubao-seedream-4-0's fixture-verified sequential set on ToAPIs\. Prompt optimization was verified with recording-provider fixtures on doubao-seedream-4-5 text-to-image\. This operation was not tested individually\.$/,
			),
		]);
	const text = queueRowFor({
		provider: "toapis",
		model: "doubao-seedream-4-5",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	});
	if (!text) throw new Error("Missing Seedream 4.5 text.");
	expect(derivedWording(text).samePath).toContain(
		"doubao-seedream-4-5 is verified on ToAPIs for nested object options using recording-provider fixtures.",
	);
});

test("Review with Images left out states the two-image set the request sends, as validation does (T3)", () => {
	for (const model of sequentialModels) {
		const { row, start } = seedreamSet(model);
		const { n: _n, ...omitted } = start;
		expect([model, derivedWording(row, omitted).images]).toEqual([
			model,
			derivedWording(row, { ...omitted, n: 2 }).images,
		]);
		expect(derivedWording(row, omitted).images?.[0]).toStartWith("A series of 2 images");
	}
});

test("Poyo.ai names the FLUX base and Muse tags without extending either role to the other", () => {
	for (const model of ["flux-3.1-image", "flux-3.1-image-fast", "muse-image-2"]) {
		const row = queueRows.find(
			({ key }) => key.model === model && key.operation === "reference-image-edit",
		);
		if (!row) throw new Error(model);
		const edit = derivedWording(row).edit;
		expect(edit).toBeDefined();
		if (model === "muse-image-2") {
			expect(edit?.order).not.toContain("base");
			expect(edit?.limit).not.toContain("256");
		} else {
			expect(edit?.order).not.toContain("@Image");
		}
	}
});
