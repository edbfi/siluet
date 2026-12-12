// G8 T3: the frame operations' narrowings, rules and dispositions, each with a passing, a negative
// and a stale-hash fixture, and the single-value frame enums coverage no longer counts.
import { describe, expect, test } from "bun:test";
import ledger from "../../docs/media-catalog.v1.json";
import { frameRoleNotes } from "../../src/lib/shared/media-catalog/frame-role-notes";
import { isFrameOperation } from "../../src/lib/shared/media-catalog/frame-roles";
import {
	qualifierDispositions,
	type ReviewedFieldExclusion,
	type ReviewedOverride,
	reviewedFieldExclusions,
	reviewedOverrides,
	reviewedRules,
} from "../../src/lib/shared/media-catalog/rules";
import { validateBody } from "../../src/lib/shared/media-catalog/schema";
import { videoDispositions } from "../../src/lib/shared/media-catalog/video-rules";
import { coverage, optionObligations } from "./coverage";
import {
	type CatalogEntry,
	deriveRow,
	deriveRows,
	type LedgerRow,
	narrowedDomain,
	pinned,
	qualifierProblems,
	type RowSources,
	staleBindings,
} from "./derive";
import { rowSchemas } from "./queue-build";
import pageReviews from "./sources/page-reviews.json";
import catalogSource from "./sources/poyo-ecfa180.json";

const rows = deriveRows();
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const option = (model: string, field: string) => {
	const found = row(model).options.find((candidate) => candidate.field === field);
	if (!found) throw new Error(`${model} ${field}`);
	return found;
};
const fluxHash = "aed6ace1167e8e0ca5b9b7d6ef919d925c7bc992e64dc8bbccbe963dde13a95c";
const ff = "first-frame-to-video";
const flf = "first-and-last-frame-to-video";
const ledgerRow = (model: string) =>
	ledger.providers.poyo.rows.find((candidate) => candidate.ids.includes(model)) as LedgerRow;
const entryOf = (model: string) =>
	catalogSource.entries.find(
		(candidate) => candidate.model_id === model,
	) as unknown as CatalogEntry;
const derive = (model: string, changes: Partial<RowSources>) =>
	deriveRow(ledgerRow(model), model, entryOf(model), { ...pinned, ...changes });

/** The G8 frame exclusions, by model, field and operation (decision 7, T3). */
const exclusions = [
	["vidu-q4", "generate_audio", ff],
	...["kling-4.0", "hailuo-03", "kling-o3/4K", "kling-o3/pro", "kling-o3/standard", "kling-2.6"]
		.concat(["kling-3.0/pro", "kling-3.0/standard", "h3-max", "h3-max-turbo"])
		.flatMap((model) => [ff, flf].map((operation) => [model, "aspect_ratio", operation])),
	...[
		"vidu-q4",
		"happy-horse",
		"happy-horse-1.1",
		"grok-imagine",
		"grok-imagine-video-1.5",
		"kling-3.0-turbo/pro",
		"kling-3.0-turbo/standard",
		"kling-1.6/standard",
		"pixverse-v6-max",
		"kling-4.0-flash",
	].map((model) => [model, "aspect_ratio", ff]),
	...["kling-o3/4K", "kling-o3/pro", "kling-o3/standard"].flatMap((model) =>
		[ff, flf].map((operation) => [model, "kling_elements", operation]),
	),
	["kling-4.0-flash", "kling_elements", ff],
	["happy-horse", "audio_setting", ff],
	...[ff, flf].map((operation) => ["hailuo-02-pro", "resolution", operation]),
	...[ff, flf].map((operation) => ["wan2.7-image-to-video", "audio_setting", operation]),
].sort();

const frameExclusions = reviewedFieldExclusions.filter((entry) =>
	isFrameOperation(entry.operation),
);
const frameOverrides = reviewedOverrides.filter(
	(entry) =>
		isFrameOperation(entry.operation) && entry.field !== "duration" && entry.field !== "resolution",
);

describe("frame narrowings", () => {
	test("the 43 frame exclusions, each bound to its row", () => {
		const g8 = frameExclusions.filter(
			(entry) => !(entry.model === "hailuo-02-pro" && entry.field === "duration"),
		);
		expect(g8.map(({ model, field, operation }) => [model, field, operation]).sort()).toEqual(
			exclusions,
		);
		expect(exclusions).toHaveLength(43);
	});

	test("each frame exclusion passes, fails on a changed quote and is stale on a changed hash", () => {
		const all = pinned.fieldExclusions ?? [];
		for (const target of frameExclusions) {
			const swap = (next: ReviewedFieldExclusion) =>
				derive(target.model, {
					fieldExclusions: all.map((entry) => (entry === target ? next : entry)),
				});
			expect(() => swap(target)).not.toThrow();
			expect(() => swap({ ...target, quote: `${target.quote} (changed)` })).toThrow();
			expect(
				staleBindings(
					rows,
					[{ ...target, schemaSha256: "0".repeat(64) }],
					[],
					[],
					[],
					pinned.pages,
					[],
					[],
					[],
					[],
				),
			).toEqual([`${target.model} ${target.field}`]);
		}
	});

	test("value overrides: Seedance 2.5 Flash and Seedance 2.5 frames send auto", () => {
		for (const model of ["seedance-2.5-flash", "seedance-2.5"])
			for (const operation of [ff, flf]) {
				expect(narrowedDomain(row(model), option(model, "aspect_ratio"), operation).values).toEqual(
					["auto"],
				);
				expect(
					narrowedDomain(row(model), option(model, "aspect_ratio"), "text-to-video").values,
				).toContain("16:9");
			}
		// Veo 3.1 Fast's and Quality's first-and-last `generation_type: "frame"` left with their
		// catalog entries at c7d4ccd, after their retirement.
		expect(
			frameOverrides.map(({ model, field, operation }) => `${model} ${field} ${operation}`).sort(),
		).toEqual([
			"seedance-2.5 aspect_ratio first-and-last-frame-to-video",
			"seedance-2.5 aspect_ratio first-frame-to-video",
			"seedance-2.5-flash aspect_ratio first-and-last-frame-to-video",
			"seedance-2.5-flash aspect_ratio first-frame-to-video",
		]);
	});

	test("each frame override passes, fails on a changed quote and is stale on a changed hash", () => {
		const all = pinned.overrides ?? [];
		for (const target of frameOverrides) {
			const swap = (next: ReviewedOverride) =>
				derive(target.model, { overrides: all.map((entry) => (entry === target ? next : entry)) });
			expect(() => swap(target)).not.toThrow();
			expect(() => swap({ ...target, quote: `${target.quote} (changed)` })).toThrow();
			expect(
				staleBindings(
					rows,
					[{ ...target, schemaSha256: "0".repeat(64) }],
					[],
					[],
					[],
					pinned.pages,
					[],
					[],
					[],
					[],
				),
			).toEqual([`${target.model} ${target.field}`]);
		}
	});

	test("the seedance-2.5 override quotes its page review and stales with the page's hash", () => {
		const target = frameOverrides.find((entry) => entry.model === "seedance-2.5");
		if (!target?.page) throw new Error("seedance-2.5 override");
		const page = pageReviews.pages.find((entry) => entry.url === target.page?.url);
		expect(page?.sha256).toBe("33f507ca19837b8d6ab9606b973e19a7bcf6e594a0859f66169b63e92f063946");
		expect(target.quote).toBe("frame mode uses `aspect_ratio: auto`");
		expect(
			(page as { overrides?: Record<string, Record<string, string>> } | undefined)?.overrides?.[
				"seedance-2.5"
			]?.aspect_ratio,
		).toContain(target.quote);
		const moved = { ...target, page: { ...target.page, sha256: "1".repeat(64) } };
		expect(() =>
			derive("seedance-2.5", {
				overrides: (pinned.overrides ?? []).map((entry) => (entry === target ? moved : entry)),
			}),
		).toThrow("pinned review lacks");
		expect(staleBindings(rows, [moved], [], [], [], pinned.pages, [], [], [], [])).toEqual([
			"seedance-2.5 aspect_ratio (page https://docs.poyo.ai/api-manual/video-series/seedance-2.5.md)",
		]);
	});
});

describe("qualifier dispositions scoped to the operations their clause names", () => {
	const scopes = (digest: string, path: string) =>
		qualifierDispositions
			.filter((entry) => entry.schemaSha256.startsWith(digest) && entry.path === path)
			.map((entry) => `${entry.operations?.join(",") ?? "all"} ${entry.applies.to}`)
			.sort();

	test("text, video-edit and single-shot modes send no qualified field; frame clauses wait", () => {
		expect(scopes("41083bcf", "properties/image_urls")).toEqual([
			`${ff} slice`,
			"text-to-video,video-edit every-model",
		]);
		expect(scopes("6778c002", "properties/end_image_url")).toEqual([
			`${ff},${flf} slice`,
			"text-to-video every-model",
		]);
		expect(scopes("fdc2e5ae", "properties/end_image_url")).toEqual([
			`${ff},${flf} slice`,
			"text-to-video every-model",
		]);
		expect(scopes("f852ca46", "properties/image_urls")).toEqual([
			"multi-shot-video-generation slice",
			`text-to-video,${ff},${flf} every-model`,
		]);
		// Hailuo 02 Pro has no resolution on its first frame; first and last keeps the 512P clause.
		expect(scopes("fdc2e5ae", "properties/resolution")).toEqual([
			`${flf} slice`,
			`${ff} narrowed`,
			"text-to-video narrowed",
		]);
		const fiveTwelve = qualifierDispositions.find(
			(entry) =>
				entry.schemaSha256.startsWith("fdc2e5ae") &&
				entry.path === "properties/resolution" &&
				entry.operations?.includes(flf),
		);
		expect([fiveTwelve?.quote, fiveTwelve?.applies]).toEqual([
			"512P is only available without end_image_url",
			expect.objectContaining({ to: "slice", slice: "question 11" }),
		]);
		expect(qualifierProblems()).toEqual([]);
	});

	test("a scoped narrowing needs each model's exclusion on each operation it scopes", () => {
		const problems = qualifierProblems({
			exclusions: reviewedFieldExclusions.filter((entry) => !isFrameOperation(entry.operation)),
		});
		expect(problems).toEqual([
			`catalog+rest 9964baaeadb1 properties/kling_elements: kling-o3/4K ${flf} has no exclusion quoting "Only allowed in \`reference-to-video\`"`,
			`catalog+rest 9964baaeadb1 properties/kling_elements: kling-o3/4K ${ff} has no exclusion quoting "Only allowed in \`reference-to-video\`"`,
			`catalog+rest 9964baaeadb1 properties/kling_elements: kling-o3/pro ${flf} has no exclusion quoting "Only allowed in \`reference-to-video\`"`,
			`catalog+rest 9964baaeadb1 properties/kling_elements: kling-o3/pro ${ff} has no exclusion quoting "Only allowed in \`reference-to-video\`"`,
			`catalog+rest 9964baaeadb1 properties/kling_elements: kling-o3/standard ${flf} has no exclusion quoting "Only allowed in \`reference-to-video\`"`,
			`catalog+rest 9964baaeadb1 properties/kling_elements: kling-o3/standard ${ff} has no exclusion quoting "Only allowed in \`reference-to-video\`"`,
			`catalog+rest fdc2e5aebec6 properties/resolution: hailuo-02-pro ${ff} has no exclusion quoting "(hailuo-02 image-to-video only)"`,
		]);
	});
});

const frameRule = (id: string) => {
	const rule = reviewedRules.find((candidate) => candidate.id === id);
	if (!rule) throw new Error(id);
	return rule;
};

describe("frame rules", () => {
	test("PixVerse's 2,048-character image-to-video prompt applies to its first frame only", () => {
		const prompt = option("pixverse-v6-max", "prompt");
		expect(narrowedDomain(row("pixverse-v6-max"), prompt, ff).maxLength).toBe(2048);
		expect(narrowedDomain(row("pixverse-v6-max"), prompt, "text-to-video").maxLength).toBe(5000);
		const rule = frameRule("pixverse-v6-max-image-prompt-catalog");
		expect(rule.check("A".repeat(2048), {})).toBeNull();
		expect(rule.check("A".repeat(2049), {})).not.toBeNull();
	});

	test("seven frame keys take an optional prompt; LTX keeps its prompt required", () => {
		const optional = [
			["kling-4.0-flash", [ff]],
			["wan2.7-image-to-video", [ff, flf]],
			["wan3.0-image-to-video", [ff, flf]],
			["wan3.0-prime-image-to-video", [ff, flf]],
		] as const;
		for (const [model, operations] of optional)
			expect(option(model, "prompt").optional).toEqual([...operations].sort());
		expect(optional.flatMap(([, operations]) => operations)).toHaveLength(7);
		for (const model of ["ltx-2.5-fast", "ltx-2.5-pro"])
			expect(option(model, "prompt").optional).toBeUndefined();
	});

	test("durations: LTX Fast's limit, Seedance 2's 4–15, Wan 2.7's 2–15, Gemini 1.2's 10 with a last frame", () => {
		const ltx = frameRule("ltx-2.5-fast-duration-catalog");
		expect(ltx.operations).toEqual(["text-to-video", ff, flf]);
		expect(ltx.check(12, { duration: 12, resolution: "1080p", fps: 48 })).not.toBeNull();
		for (const source of ["catalog", "rest"]) {
			// G8b extends the same words to reference mode.
			expect(frameRule(`seedance-2-duration-${source}`).operations).toEqual([
				"text-to-video",
				ff,
				flf,
				"reference-to-video",
			]);
			const wan = frameRule(`wan2.7-image-to-video-duration-${source}`);
			expect(wan.operations).toEqual([ff, flf]);
			expect([wan.minimum, wan.maximum]).toEqual([2, 15]);
			expect(wan.check(1, {})).not.toBeNull();
			expect(wan.check(15, {})).toBeNull();
			const gemini = frameRule(`gemini-omni-1.2-flash-last-frame-duration-${source}`);
			expect(gemini.operations).toEqual([flf]);
			expect(gemini.check(11, {})).not.toBeNull();
			expect(gemini.check(10, {})).toBeNull();
		}
		expect(
			narrowedDomain(row("gemini-omni-1.2-flash"), option("gemini-omni-1.2-flash", "duration"), flf)
				.maximum,
		).toBe(10);
		expect(
			narrowedDomain(row("gemini-omni-1.2-flash"), option("gemini-omni-1.2-flash", "duration"), ff)
				.maximum,
		).toBe(15);
		expect(
			narrowedDomain(row("wan2.7-image-to-video"), option("wan2.7-image-to-video", "duration"), ff),
		).toMatchObject({
			minimum: 2,
			maximum: 15,
		});
	});

	test("Flux 3's count clause: one image for its first frame, two for its first and last, as its role notes type", () => {
		const flux = [
			["flux-3/image-to-video", ff, 1],
			["flux-3/first-last-frame-to-video", flf, 2],
		] as const;
		const urls = (count: number) =>
			Array.from({ length: count }, (_, i) => `https://e.test/${i}.png`);
		for (const [model, operation, count] of flux)
			for (const source of ["catalog", "rest"]) {
				const rule = frameRule(`${model}-image-urls-${source}`);
				expect([rule.model, rule.operations, rule.field, rule.items]).toEqual([
					model,
					[operation],
					"image_urls",
					count,
				]);
				expect(rule.check(urls(count), {})).toBeNull();
				expect(rule.check(urls(3 - count), {})).not.toBeNull();
			}
		const dispositions = qualifierDispositions.filter(
			(entry) => entry.schemaSha256 === fluxHash && entry.path === "properties/image_urls",
		);
		expect(
			dispositions.map((entry) => `${entry.operations?.join(",")} ${entry.applies.to}`).sort(),
		).toEqual([
			`${flf} ruled`,
			`${ff} ruled`,
			"text-to-video,positioned-keyframes-to-video,video-extension every-model",
		]);
		expect(qualifierProblems()).toEqual([]);
		// A rule whose count its role note does not type is a problem, as is a missing note.
		const i2v = frameRule("flux-3/image-to-video-image-urls-rest");
		expect(
			qualifierProblems({
				rules: reviewedRules.map((rule) => (rule === i2v ? { ...rule, items: 2 } : rule)),
			}),
		).toEqual([
			`catalog+rest ${fluxHash.slice(0, 12)} properties/image_urls: flux-3/image-to-video ${ff} has 1 image_urls slot in its role note, not 2`,
		]);
		expect(
			qualifierProblems({
				roleNotes: frameRoleNotes.filter(
					(note) => note.model !== "flux-3/first-last-frame-to-video",
				),
			}),
		).toEqual(
			["catalog", "rest"].map(
				() =>
					`catalog+rest ${fluxHash.slice(0, 12)} properties/image_urls: flux-3/first-last-frame-to-video ${flf} has 0 image_urls slots in its role note, not 2`,
			),
		);
	});

	test("Flux 3's pinned schemas take exactly its frame count, and refuse a missing image_urls", () => {
		const images = (count: number) =>
			count
				? { image_urls: Array.from({ length: count }, (_, i) => `https://e.test/${i}.png`) }
				: {};
		for (const [model, operation, count] of [
			["flux-3/image-to-video", ff, 1],
			["flux-3/first-last-frame-to-video", flf, 2],
		] as const) {
			// Derivation's minimal request sends the count, so the row stays queue-eligible.
			expect([model, row(model).pending]).toEqual([model, []]);
			const schemas = rowSchemas(row(model));
			const refused = `image_urls must hold exactly ${count} image${count === 1 ? "" : "s"}`;
			for (const sent of [0, 1, 2, 3]) {
				const errors = validateBody(
					schemas,
					{ prompt: "A heron", ...images(sent) },
					reviewedRules,
					{
						model,
						operation,
					},
				);
				expect([model, sent, errors.includes(`catalog: ${refused}`)]).toEqual([
					model,
					sent,
					sent !== count,
				]);
				expect([model, sent, errors.includes(`API: ${refused}`)]).toEqual([
					model,
					sent,
					sent !== count,
				]);
				if (sent === count) expect(errors).toEqual([]);
			}
		}
	});

	test("a count rule must bind a frame operation, by its own operations or its disposition's", () => {
		const i2v = frameRule("flux-3/image-to-video-image-urls-catalog");
		const swap = (next: typeof i2v) =>
			qualifierProblems({ rules: reviewedRules.map((rule) => (rule === i2v ? next : rule)) });
		expect(swap({ ...i2v, operations: undefined })).toEqual([]);
		expect(swap({ ...i2v, operations: undefined, items: 2 })).toEqual([
			`catalog+rest ${fluxHash.slice(0, 12)} properties/image_urls: flux-3/image-to-video ${ff} has 1 image_urls slot in its role note, not 2`,
		]);
		const text = { ...i2v, operations: ["text-to-video"] };
		const scope = qualifierDispositions.map((entry) =>
			entry.schemaSha256 === fluxHash &&
			entry.applies.to === "ruled" &&
			entry.applies.models.includes("flux-3/image-to-video")
				? { ...entry, operations: ["text-to-video"] }
				: entry,
		);
		expect(
			qualifierProblems({
				rules: reviewedRules.map((rule) => (rule === i2v ? text : rule)),
				dispositions: scope,
			}),
		).toContain(
			`catalog+rest ${fluxHash.slice(0, 12)} properties/image_urls: flux-3/image-to-video-image-urls-catalog states an item count but binds no frame operation`,
		);
	});

	test("each frame rule fails on a changed quote and is stale on a changed hash", () => {
		const frameRules = reviewedRules.filter((rule) => rule.operations?.some(isFrameOperation));
		expect(frameRules.length).toBeGreaterThanOrEqual(14);
		for (const target of frameRules) {
			const swap = (next: typeof target) =>
				derive(target.model, {
					rules: reviewedRules.map((rule) => (rule === target ? next : rule)),
				});
			expect(() => swap(target)).not.toThrow();
			expect(() => swap({ ...target, quote: `${target.quote} (changed)` })).toThrow();
			expect(
				staleBindings(
					rows,
					[],
					[],
					[{ ...target, schemaSha256: "0".repeat(64) }],
					[],
					pinned.pages,
					[],
					[],
					[],
					[],
				),
			).toEqual([`${target.model} ${target.field ?? "input"} (${target.source} rule)`]);
		}
	});

	test("x-server-validation has first-frame and first-and-last-frame dispositions on its four rows", () => {
		const frames = videoDispositions.filter((entry) => entry.operations.some(isFrameOperation));
		expect(
			frames.map(({ models, operations }) => `${models[0]} ${operations.join(",")}`).sort(),
		).toEqual([
			`gemini-omni-1.2-flash ${ff},${flf}`,
			`kling-4.0-flash ${ff}`,
			`ltx-2.5-fast ${ff},${flf}`,
			`ltx-2.5-pro ${ff},${flf}`,
		]);
		for (const model of [
			"gemini-omni-1.2-flash",
			"kling-4.0-flash",
			"ltx-2.5-fast",
			"ltx-2.5-pro",
		]) {
			expect(row(model).operationPending?.[ff]).toBeUndefined();
			expect(row(model).pending).toEqual([]);
		}
		for (const target of frames)
			expect(
				staleBindings(
					rows,
					[],
					[],
					[],
					[{ ...target, schemaSha256: "0".repeat(64) }],
					{},
					[],
					[],
					[],
					[],
				),
			).toEqual([`${target.id} (disposition)`]);
		// Without its frame disposition, the construct keeps the frame key pending again.
		const gemini = frames.find((entry) => entry.models.includes("gemini-omni-1.2-flash"));
		expect(
			derive("gemini-omni-1.2-flash", {
				dispositions: videoDispositions.filter((entry) => entry !== gemini),
			}).operationPending?.[ff],
		).toEqual(["schema uses x-server-validation"]);
	});
});

describe("single-value frame enums are fixed values, not obligations", () => {
	const key = (model: string, operation: string) => ({
		provider: "poyo" as const,
		model,
		route: "POST /api/generate/submit",
		operation,
		verified: false,
	});
	test("a single-value enum on a frame operation emits no item; text and image rows still do", () => {
		expect(
			optionObligations(
				key("hailuo-03", ff),
				row("hailuo-03"),
				option("hailuo-03", "resolution"),
				undefined,
				"G8",
			),
		).toEqual([]);
		expect(
			optionObligations(
				key("kling-4.0-flash", ff),
				row("kling-4.0-flash"),
				option("kling-4.0-flash", "resolution"),
				undefined,
				"G8",
			),
		).toEqual([]);
		expect(
			optionObligations(
				key("hailuo-03", "text-to-video"),
				row("hailuo-03"),
				option("hailuo-03", "resolution"),
				undefined,
				"G7",
			),
		).toHaveLength(1);
		const image = rows.find(
			(candidate) =>
				candidate.media === "image" &&
				candidate.options.some(
					(entry) => entry.kind === "enum" && entry.domain.values?.length === 1,
				),
		);
		if (image) {
			const single = image.options.find(
				(entry) => entry.kind === "enum" && entry.domain.values?.length === 1,
			);
			if (single)
				expect(
					optionObligations(key(image.model, image.operations[0]), image, single, undefined, "G4")
						.length,
				).toBeGreaterThan(0);
		}
	});

	test("T3's figure, 1,873, then T4 −6, T5 −21, T6 +2 and T7 −17, and 23 video kling_elements items", () => {
		const result = coverage({ rows });
		// G8b T3 then narrows reference mode (−10), T4 counts its unsent inputs (+59), T6 queues
		// five reference keys (−30) and T7 four more (−16). G11a covers the ToAPIs Mini text
		// operation (−1) and records seven uncovered items (+7). G11b adds 12 for two frame keys.
		// G11c adds four held keys, fourteen pending options and two held outputs (+20). Provider
		// scoping removes one leaked ToAPIs image-reference obligation. Mini’s full video range
		// removes one pending item. Its text scalar slice verifies seed, watermark and fixed
		// duration, with Auto held (−2 net). G14a qualifies H3 Max text at 1080p 21:9 (−1).
		// Kling removes two pending items. G14b qualifies Seedance 2 text at 1080p 4:3 and 3:4 (−2).
		// G11c verifies Mini's image-and-audio key and lists its 12 uncovered options (+11 net).
		// Images offers Ideogram 4.6's count on its text and edit keys (−2), S2's six keys (−6), S4's six (−6),
		// S3's two Kling 4.0 keys (−2), S5's six Seedream keys (−6), S6's three Kling O keys (−3) and
		// S7's four Wan 2.7 keys (−4).
		// Vendor frame bounds queue Runway Gen-4.5, Seedance 1.0 Pro and Wan 2.6's text (−12), and
		// model-page notes Kling 2.5 Turbo Pro and 2.6's (−8).
		// Runway's four text ratios Runway does not size are held items (+4).
		// The G11a admission review covers three text keys and lists eight of their options (+5).
		expect(
			result.items.filter((item) => item.state !== "verified" && item.state !== "contract-covered"),
		).toHaveLength(
			1873 -
				6 -
				21 +
				2 -
				17 -
				10 +
				59 -
				30 -
				16 +
				120 +
				6 +
				12 +
				20 -
				2 -
				2 -
				1 -
				2 -
				2 +
				11 -
				2 -
				6 -
				6 -
				2 -
				6 -
				3 -
				4 -
				12 -
				8 +
				4 +
				5 - // G11a's admission review covers three keys and lists eight of their options.
				2 - // S9: the Kling series' four pending items leave and two join question 11.
				9 - // Seedream 5.0 Pro's model page queues its text and edit.
				8 - // Wan 3.0's frame keys offer adaptive at 480p and 720p (Alibaba Cloud).
				10 + // Wan 3.0's two reference keys queue on Alibaba Cloud's ratio,
				10 + // holding 1080p at five ratios each: no source states that frame.
				18 + // The Wan 3.0 amendment's two text keys list ten uncovered options and cells each.
				2 + // Kling Image 4.0's ToAPIs page allows `n` 1–9 since 2026-12-09: `n` 2–9 is pending on its two keys.
				132 + // HappyWan and HappyWan Prime, added at 31c3c39 (66 each).
				28 + // MAGI-2, added at 31c3c39.
				22 + // Nano Banana 3, added at 31c3c39.
				9 + // LTX 2.5's new shared OpenAPI input disputes Pro's duration, fps and resolution. (Seedance 1.5 Pro's three held cells became its three unsupported keys.)
				20 - // The ToAPIs ledger's HappyWan, HappyWan Prime and Nano Banana 3 keys, with the Official edition's direct upscaling, pending until admitted.
				6 + // T2: Images offers H3 Image's and both Official IDs' counts, text and edit.
				1 + // Rule 3's text keys: grok-video-1.5 is verified, holding 1080p at 21:9 and its prompt limit.
				9 + // The four MiniMax H3 keys are covered: Max's expansion mode and held cells, H3's 2K cells and three seed bounds.
				2 + // happyhorse-1.1 is verified, holding 1080P at 9:21 and 21:9 and its top-level seed 0.
				9 + // Both Gemini Omni Official keys are covered: their metadata, prompt limits, Flash's omitted duration and 1.1's 4K.
				26 + // Batch 2's two Vidu Q3 keys are covered: their metadata, twelve ratio cells awaiting a ratio rule and seed bounds each.
				13 - // The four Kling keys: four metadata items, three negative prompts, six 4k cells and Omni's four ratio cells, less the four keys.
				33 - // One-output notes: seven keys' 40 pending items are covered; Nano Banana 3's held 8K and 4K and MAGI-2's two 1080p cells join.
				1 + // MAGI-2's text never sends auto, so its 1080p × auto item leaves.
				2 + // MAGI-2's 21:9 is held over the caps, and its 4:3 and 3:4 as an area tier.
				8 - // Rule 7's two Kling 4.0 keys: 4.0's HDR, five held cells and three auto cells, and Flash's auto ratio, less the two keys.
				2 - // One output by default (2026-12-10): Images offers ToAPIs Kling Image 4.0's `n` 1–9 on its two keys.
				31 + // Veo 3.1 Fast and Quality, retired on 2026-12-10: their three held keys and 28 open options leave,
				7 + // and their seven keys are provider unsupported.
				1 + // veo3.1-lite's duration: its spec's 8 alone against the catalog's 4, 6 and 8 (question 8).
				1 + // Nano Banana 3 Official's layered SVG generation (text-to-svg), pending in Phase 3.
				23 - // Flux 3.1's four keys and 19 options, placed on 2026-12-10 (15 pending, four question 10).
				14 + // The WebM example holds lift (2026-12-10): four text keys and 16 options are covered, six 4k cells join.
				16 - // ToAPIs Nano Banana 3 covers four keys and adds 20 uncovered option items.
				2 - // Host and maker frame documentation (2026-12-10) lifts nine frame holds.
				12 + // C1 covers five net pending items and seven unknown items.
				7 - // ToAPIs Wan 2.6 adds eight uncovered options and clears one pending key.
				5 - // G14c covers five pending text cells.
				4 + // Both Qwen variants offer negative prompt on text and edit.
				12 + // Nano Banana 3 Standard: five pending Phase 3 keys and seven held options.
				114 + // Midjourney (15 keys, 98 options) and Omni 1.1’s disputed seventh reference.
				14 + // ToAPIs: six Seedream, four Muse and four MAGI-2 keys.
				7 - // Official’s edit, five previously offered options and its reference input.
				4 + // Qwen documents the full set of named ratios on all four keys.
				2, // Both 2.1 Official keys still need continuation.
		);
		const elements = result.items.filter(
			(item) =>
				item.option === "kling_elements" &&
				rows.find((candidate) => candidate.model === item.model)?.media === "video",
		);
		expect(elements).toHaveLength(23);
	});
});
