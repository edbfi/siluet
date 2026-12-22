// G8 T3: the frame operations' narrowings, rules and dispositions, each with a passing, a negative
// and a stale-hash fixture, and the single-value frame enums coverage no longer counts.
import { describe, expect, test } from "bun:test";
import ledger from "../../docs/media-catalog.v1.json";
import {
	type ReviewedFieldExclusion,
	type ReviewedOverride,
	reviewedFieldExclusions,
	reviewedOverrides,
} from "../../src/lib/server/providers/poyo/catalog/overrides";
import { qualifierDispositions } from "../../src/lib/server/providers/poyo/catalog/qualifiers";
import { reviewedRules } from "../../src/lib/server/providers/poyo/catalog/rules";
import { videoDispositions } from "../../src/lib/server/providers/poyo/catalog/video/dispositions";
import { frameRoleNotes } from "../../src/lib/shared/media-catalog/frame-role-notes";
import { isFrameOperation } from "../../src/lib/shared/media-catalog/frame-roles";
import { validateBody } from "../../src/lib/shared/media-catalog/schema";
import { providerCounts } from "../../src/lib/shared/video-studio/kling-references";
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
import catalogSource from "./sources/poyo-51e1b35.json";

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
	...[ff, flf].map((operation) => ["kling-4.5-preview", "draft_task_id", operation]),
	...[ff, flf].map((operation) => ["kling-4.5-preview", "aspect_ratio", operation]),
	["pixverse-v7", "aspect_ratio", ff],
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
	...[ff, flf].map((operation) => ["kling-4.0", "kling_elements", operation]),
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
	test("the 50 frame exclusions, each bound to its row", () => {
		const g8 = frameExclusions.filter(
			(entry) => !(entry.model === "hailuo-02-pro" && entry.field === "duration"),
		);
		expect(g8.map(({ model, field, operation }) => [model, field, operation]).sort()).toEqual(
			exclusions,
		);
		expect(exclusions).toHaveLength(50);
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

	test("value overrides: Seedance 2.5 and 2.6 frames send auto on both editions", () => {
		for (const model of [
			"seedance-2.5-flash",
			"seedance-2.5",
			"seedance-2.6",
			"seedance-2.6-flash",
		])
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
			"kling-3.0/standard multi_shots first-and-last-frame-to-video",
			"kling-o3/standard multi_shots first-and-last-frame-to-video",
			"kling-o3/standard multi_shots first-frame-to-video",
			"seedance-2.5 aspect_ratio first-and-last-frame-to-video",
			"seedance-2.5 aspect_ratio first-frame-to-video",
			"seedance-2.5-flash aspect_ratio first-and-last-frame-to-video",
			"seedance-2.5-flash aspect_ratio first-frame-to-video",
			"seedance-2.6 aspect_ratio first-and-last-frame-to-video",
			"seedance-2.6 aspect_ratio first-frame-to-video",
			"seedance-2.6-flash aspect_ratio first-and-last-frame-to-video",
			"seedance-2.6-flash aspect_ratio first-frame-to-video",
			"veo3.1-fast-official generation_type first-and-last-frame-to-video",
			"veo3.1-quality-official generation_type first-and-last-frame-to-video",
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

	test("frame prompts are optional on the named models and required for LTX", () => {
		const optional = [
			["kling-4.0-flash", [ff]],
			["kling-4.5-preview", [ff, flf]],
			["wan2.7-image-to-video", [ff, flf]],
			["wan3.0-image-to-video", [ff, flf]],
			["wan3.0-prime-image-to-video", [ff, flf]],
		] as const;
		for (const [model, operations] of optional)
			expect(option(model, "prompt").optional).toEqual([...operations].sort());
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

	test("x-server-validation has first-frame and first-and-last-frame dispositions on its five rows", () => {
		const frames = videoDispositions.filter((entry) => entry.operations.some(isFrameOperation));
		expect(
			frames.map(({ models, operations }) => `${models[0]} ${operations.join(",")}`).sort(),
		).toEqual([
			`gemini-omni-1.2-flash ${ff},${flf}`,
			`kling-4.0 ${flf}`,
			`kling-4.0 ${ff}`,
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

	test("21 pending video kling_elements items remain in coverage", () => {
		const result = coverage({ rows });
		const elements = result.items.filter(
			(item) =>
				item.option === "kling_elements" &&
				item.state === "pending" &&
				rows.find((candidate) => candidate.model === item.model)?.media === "video",
		);
		expect(elements).toHaveLength(21);
		expect(
			elements.filter(
				(item) => item.model === "kling-4.0" && [ff, flf, "text-to-video"].includes(item.operation),
			),
		).toEqual([]);
		expect(
			elements.some(
				(item) => item.model === "kling-4.0" && item.operation === "reference-to-video",
			),
		).toBe(true);
	});
});

test("Kling 4.0 replaces only generation allOf with an exact one-prompt media choice", () => {
	const model = "kling-4.0";
	const schemas = rowSchemas(row(model));
	const link = "https://images.example.org/1";
	for (const operation of ["text-to-video", "reference-to-video", ff, flf]) {
		const target = { model, operation, dispositions: videoDispositions };
		const media =
			operation === ff || operation === flf
				? { image_urls: operation === ff ? [link] : [link, link] }
				: {
						aspect_ratio: "16:9",
						...(operation === "reference-to-video" && { reference_image_urls: [link] }),
					};
		const minimal = {
			prompt: "hello",
			...media,
			duration: 5,
			resolution: "720p",
			dynamic_range: "sdr",
		};
		for (const wire of Object.keys(minimal)) {
			const partial = Object.fromEntries(Object.entries(minimal).filter(([name]) => name !== wire));
			expect(
				validateBody(schemas, { ...minimal, [wire]: null }, reviewedRules, target),
			).not.toEqual([]);
			expect(validateBody(schemas, partial, reviewedRules, target).length).toBeGreaterThan(0);
		}
		expect(validateBody(schemas, minimal, reviewedRules, target)).toEqual([]);
		for (const extra of [
			{ multi_prompt: [] },
			{ video_url: link },
			{ kling_elements: [] },
			{ reference_video_urls: [link] },
			{ other: true },
			{ prompt: null },
			{ prompt: " " },
			{ callback_url: link },
			{ enable_safety_checker: false },
			{
				image_urls: operation === ff || operation === "reference-to-video" ? [link, link] : [link],
			},
			{ reference_image_urls: [] },
			{ reference_image_urls: Array(11).fill(link) },
			{ aspect_ratio: "4:3" },
			{ resolution: "4k" },
			{ duration: 2 },
			{ duration: 31 },
			{ duration: 4.5 },
			{ dynamic_range: "hdr", resolution: "1080p" },
			{ dynamic_range: "hdr", resolution: "720p" },
			{ image_urls: [link, link], reference_image_urls: [link] },
		])
			expect(
				validateBody(schemas, { ...minimal, ...extra }, reviewedRules, target).length,
			).toBeGreaterThan(0);
		expect(
			validateBody(schemas, { ...minimal, prompt: undefined }, reviewedRules, target).length,
		).toBeGreaterThan(0);
		expect(
			validateBody(schemas, minimal, reviewedRules, { ...target, dispositions: [] }).length,
		).toBeGreaterThan(0);
		expect(validateBody(schemas, minimal, [], target).length).toBeGreaterThan(0);
		expect(
			validateBody(
				{ ...schemas, catalog: { ...schemas.catalog, sha256: "changed" } },
				minimal,
				reviewedRules,
				target,
			).length,
		).toBeGreaterThan(0);
	}
});

test("Kling 4.0 keeps an explicit ratio with a starting frame and image subjects beside references", () => {
	const model = "kling-4.0";
	const schemas = rowSchemas(row(model));
	const target = { model, operation: "reference-to-video", dispositions: videoDispositions };
	const link = "https://images.example.org/front?signed=1";
	const body = {
		prompt: "move",
		duration: 5,
		resolution: "1080p",
		dynamic_range: "sdr",
		aspect_ratio: "16:9",
		reference_image_urls: [link],
		image_urls: [link],
		kling_elements: [{ element_input_urls: [link, link] }],
	};
	expect(validateBody(schemas, body, reviewedRules, target)).toEqual([]);
	const views = (n: number) => ({ element_input_urls: Array(n).fill(link) });
	for (const [refs, start, subjects, allowed] of [
		[0, 0, [], false],
		[1, 0, [], true],
		[9, 1, [], true],
		[10, 0, [], true],
		[10, 1, [], false],
		[11, 0, [], false],
		[1, 2, [], false],
		[1, 1, [2, 2, 2, 2], true],
		[1, 0, [2, 2, 2, 2, 2], true],
		[7, 1, Array(7).fill(4), true],
		[8, 1, Array(7).fill(2), false],
		[1, 0, Array(8).fill(2), false],
		[1, 1, [1], false],
		[1, 1, [5], false],
	] as const)
		expect(providerCounts(refs, start, subjects)).toBe(allowed);
	for (const patch of [
		{ image_urls: [] },
		{ image_urls: [link, link] },
		{ image_urls: null },
		{ image_urls: ["https://localhost/a"] },
		{ reference_image_urls: Array(10).fill(link) },
		{ reference_image_urls: [] },
		{ reference_image_urls: ["HTTP://images.example.org/1"] },
		...[
			null,
			[],
			[null],
			[{}],
			[views(1)],
			[views(5)],
			Array(5).fill(views(2)),
			Array(7).fill(views(2)),
			Array(8).fill(views(2)),
			[{ element_input_video_urls: [link] }],
			...[
				"id",
				"name",
				"element_id",
				"element_input_video_urls",
				"audio_url",
				"file",
				"stage",
				"extra",
			].map((name) => [{ ...views(2), [name]: link }]),
			...[
				null,
				{},
				1,
				"https://127.0.0.1/a",
				"HTTPS://images.example.com/front",
				"https://user@images.example.org/",
				"data:image/jpeg;base64,abc",
			].map((value) => [{ element_input_urls: [value, link] }]),
		].map((kling_elements) => ({ kling_elements })),
		{ aspect_ratio: "auto" },
		{ resolution: "1080p", aspect_ratio: "21:9" },
		{ reference_video_urls: [link] },
		{ video_url: link },
		{ audio_url: link },
		{ multi_prompt: [] },
		{ enable_safety_checker: false },
	])
		expect(validateBody(schemas, { ...body, ...patch }, reviewedRules, target)).not.toEqual([]);
	for (const operation of [ff, flf, "text-to-video", "video-edit"])
		expect(validateBody(schemas, body, reviewedRules, { ...target, operation })).not.toEqual([]);
	expect(
		validateBody(schemas, { ...body, kling_elements: [views(4)] }, reviewedRules, target),
	).toEqual([]);
	expect(
		validateBody(
			schemas,
			{ ...body, kling_elements: Array(4).fill(views(2)) },
			reviewedRules,
			target,
		),
	).toEqual([]);
});
