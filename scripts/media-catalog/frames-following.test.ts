// G8: the input-following frame rows queue with their records, each record's quote bound where it
// stands, within each tier's shape bound. T5: the rows without a ratio.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { videoQueueRows } from "../../src/lib/shared/media-catalog/video-queue";
import {
	cellVerdict,
	explicitRatios,
	followingRecord,
	inputFollowing,
} from "../../src/lib/shared/video-studio/frames";
import { coverage } from "./coverage";
import { deriveRows, frameRecordBinds, pinned, staleBindings } from "./derive";
import { pickerRows } from "./picker";
import { composerRow, queuePath, queueProjection } from "./queue";
import { rowSchemas } from "./queue-build";
import pageReviews from "./sources/page-reviews.json";

const rows = deriveRows();
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const ff = "first-frame-to-video";
const flf = "first-and-last-frame-to-video";
const queued = queueProjection(rows).rows;
const frameRow = (model: string, operation: string) => {
	const found = queued.find(({ key }) => key.model === model && key.operation === operation);
	if (!found) throw new Error(`${model} ${operation} does not queue.`);
	return found;
};

describe("each input-following record is bound where its quote stands", () => {
	test("a page record's quote stands in its page review at the pinned digest; a schema record's in its field", () => {
		for (const record of inputFollowing) {
			const { source } = record;
			if (source.kind === "page") {
				const page = pageReviews.pages.find((entry) => entry.url === source.url) as
					| { sha256: string; following?: Record<string, string> }
					| undefined;
				expect([record.model, page?.sha256]).toEqual([record.model, source.sha256]);
				expect(page?.following?.[record.model]).toContain(source.quote);
			} else if (source.kind !== "vendor") {
				const schemas = rowSchemas(row(record.model));
				const schema = source.source === "catalog" ? schemas.catalog : schemas.rest;
				expect([record.model, schema?.sha256]).toEqual([record.model, source.sha256]);
				const properties = (schema?.schema.properties ?? {}) as Record<
					string,
					{ description?: string }
				>;
				const description = properties[source.field]?.description;
				// A ratio record binds the schema even where the ratio has no description (Wan).
				if (source.kind === "schema" || source.quote) expect(description).toContain(source.quote);
			}
			// A vendor's `auto` stands in its own watched pages (decisions, "Vendor frame evidence").
			if (record.auto && record.autoSources)
				expect(record.autoSources.some((page) => page.quote.includes(record.auto as string))).toBe(
					true,
				);
			else if (record.auto) {
				const schemas = rowSchemas(row(record.model));
				const declared = schemas.catalog.schema.properties as Record<
					string,
					{ description?: string }
				>;
				expect(declared.aspect_ratio?.description).toContain(record.auto);
			}
		}
		// A vendor's `auto` binds only while its quote stands in the vendor's recorded words.
		const wan = inputFollowing.find((record) => record.autoSources);
		if (!wan?.autoSources) throw new Error("no vendor auto record");
		const pages = pinned.pages ?? {};
		expect(frameRecordBinds(wan, false, rows, pages)).toBe(true);
		const reworded = wan.autoSources.map((source) => ({
			...source,
			quote: source.quote.replaceAll(wan.auto as string, "the model picks a ratio"),
		}));
		expect(frameRecordBinds({ ...wan, autoSources: reworded }, false, rows, pages)).toBe(false);
		// Each page a record cites is watched by drift through page-reviews.json.
		const watched = new Set(Object.keys(pinned.pages ?? {}));
		for (const { source } of inputFollowing)
			if (source.kind === "page") expect(watched.has(source.url)).toBe(true);
	});
});

describe("T5: the input-following rows without a ratio", () => {
	test("exactly these six keys queue beside H3 Max's two, each on its in-bound tiers", () => {
		const t5Models = [
			"h3-max",
			"h3-max-turbo",
			"kling-4.0-flash",
			"pixverse-v6-max",
			"seedance-2.5-flash",
		];
		const frames = queued.filter(
			({ key }) => key.operation.includes("frame-to-video") && t5Models.includes(key.model),
		);
		expect(frames.map(({ key }) => `${key.model} ${key.operation}`)).toEqual([
			`h3-max ${ff}`,
			`h3-max ${flf}`,
			`h3-max-turbo ${ff}`,
			`h3-max-turbo ${flf}`,
			`kling-4.0-flash ${ff}`,
			`pixverse-v6-max ${ff}`,
			`seedance-2.5-flash ${ff}`,
			`seedance-2.5-flash ${flf}`,
		]);
		const offered = (model: string, operation: string) =>
			frameRow(model, operation).cells?.offered.map((cell) => cell.resolution);
		expect(offered("h3-max-turbo", ff)).toEqual(["480p", "768p"]);
		expect(offered("pixverse-v6-max", ff)).toEqual(["360p", "540p", "720p"]);
		expect(offered("kling-4.0-flash", ff)).toEqual(["720p"]);
		expect(offered("seedance-2.5-flash", flf)).toEqual(["480p", "720p"]);
		// 1080p is held on each row that documents it.
		for (const [model, operation] of [
			["h3-max-turbo", ff],
			["pixverse-v6-max", ff],
		])
			expect(frameRow(model, operation).cells?.held.map(({ cell }) => cell.resolution)).toEqual([
				"1080p",
			]);
		for (const entry of frames) expect(entry.following).toBe(true);
		const pixverse = pickerRows(rows).find((entry) => entry.model === "pixverse-v6-max");
		expect(pixverse?.queue).toEqual(["text-to-video", ff]);
	});

	test("the three closed-absent rows queue only after the D4 acknowledgement", () => {
		for (const model of ["pixverse-v6-max", "kling-4.0-flash", "seedance-2.5-flash"])
			expect(frameRow(model, ff).d4.d4).toBe("closed-absent");
		expect(frameRow("h3-max-turbo", ff).d4.d4).toBe("declared");
	});

	test("PixVerse's first frame takes 2,048 characters, its text-to-video 5,000", () => {
		expect(frameRow("pixverse-v6-max", ff).prompt).toMatchObject({
			max: 2048,
			maxBytes: 8192,
			documented: true,
		});
		expect(frameRow("pixverse-v6-max", "text-to-video").prompt).toMatchObject({ max: 5000 });
	});

	test("Kling 4.0 Flash's first-frame prompt is optional; LTX and text-to-video keep theirs required", () => {
		expect(frameRow("kling-4.0-flash", ff).prompt.optional).toBe(true);
		expect(frameRow("kling-4.0-flash", "text-to-video").prompt.optional).toBeUndefined();
		for (const model of ["h3-max-turbo", "pixverse-v6-max", "seedance-2.5-flash"])
			expect(frameRow(model, ff).prompt.optional).toBeUndefined();
	});

	test("single values are sent fixed: Seedance's auto and Kling's 720p, which the browser's cells omit", () => {
		const seedance = frameRow("seedance-2.5-flash", flf);
		expect(seedance.fixed).toEqual({ aspect_ratio: "auto" });
		expect(seedance.cells?.fields).toEqual(["aspect_ratio", "resolution"]);
		expect(composerRow(seedance as never).cells).toEqual({
			fields: ["resolution"],
			offered: [{ resolution: "480p" }, { resolution: "720p" }],
		});
		const kling = frameRow("kling-4.0-flash", ff);
		expect(kling.fixed).toEqual({ resolution: "720p" });
		expect(kling.fields.map(({ wire }) => wire)).toEqual(["duration"]);
		expect(kling.cells?.fields).toEqual(["resolution"]);
		expect(composerRow(kling as never).cells).toBeUndefined();
	});

	test("the five shipped single-value rows and the 25 text rows keep their projections and digests", () => {
		// No text-to-video or image row carries a fixed value from G8. Kling 3.0's Standard and Pro text
		// rows, queued on their model page (2026-12-10), send the required `multi_shots` as `false`
		// under their reviewed exclusion ("When false, use prompt string."), and so do Kling O3's,
		// queued on Runway's O3 sizes the same day ("When true, use `multi_prompt` instead of `prompt`.").
		const multiShot = ["kling-3.0/pro", "kling-3.0/standard", "kling-o3/pro", "kling-o3/standard"];
		for (const entry of queued.filter(({ key }) => key.operation === "text-to-video"))
			expect([entry.key.model, entry.fixed]).toEqual([
				entry.key.model,
				multiShot.includes(entry.key.model) ? { multi_shots: false } : undefined,
			]);
		const kling = videoQueueRows.find(
			({ key }) => key.model === "kling-4.0-flash" && key.operation === "text-to-video",
		);
		expect(kling?.fields.find(({ wire }) => wire === "resolution")?.values).toEqual(["720p"]);
		// The image projection is unchanged by G8 (`ideogram-v4.6-edit` keeps its one-value enum).
		// G16 T0 then moved its contract digests to the server's `image-contracts.json`, and T3
		// set each image row on its largest tier. G15 T3 marked five edit size fields' follow values,
		// and the shipped rows then left out their unread `formats`, `gallery` and `expected`. The
		// client trim then wrote the file in the compact format; its rows with the Kling series hash to `d02ebc16…`
		// (projection-snapshot.test.ts). Ideogram 4.6's Images, then S2's, S4's, Kling 4.0's (S3), S5's, Kling O's (S6) Wan 2.7's (S7) and the Kling series' (S9), then Seedream 5.0 Pro's model-page note, changed it on purpose.
		// At 31c3c39 Recraft V4.1's three rows read both schemas for D4, then their spec's WebP, and
		// the rows ship their `expected` type for Review. Writing each row as an array of its columns
		// changed the bytes but not the rows (`2d1ce86a…` before). Nano Banana 3's text and edit rows
		// then queued on its docs page, its 8K held (`ffaedbe8…` before), and refused a transparent
		// JPEG (`1207fa6f…` before). The c7d4ccd re-pin moves only its revision and date
		// (`10d0ca07…` before).
		// Tabulating field descriptors changes only the encoded bytes (`35ca8fdc…` before).
		// ecfa180 updates the file’s revision and date; image rows and contract digests stand.
		expect(createHash("sha256").update(readFileSync(queuePath)).digest("hex")).toBe(
			"3328f62432c830eb19e41b36d0810a4216f6c604e6bb7bb7ea11848e94ccd79f",
		);
	});

	test("T5's figure was 1,846; T6 adds two and T7 removes 17 (see below)", () => {
		// G8b T3 then narrows reference mode (−10), T4 counts its unsent inputs (+59), T6 queues
		// five reference keys (−30) and T7 four more (−16). G11a covers the ToAPIs Mini text
		// operation (−1) and records seven uncovered items (+7). G11b adds 12 for two frame keys.
		// G11c adds four held keys, fourteen pending options and two held outputs (+20). Provider
		// scoping removes one leaked ToAPIs image-reference obligation. Mini’s full video range
		// removes one pending item. Its text scalar slice verifies seed, watermark and fixed
		// duration, with Auto held (−2 net). G14a removes one H3 Max text envelope item.
		// Kling removes two pending items. G14b removes two Seedance 2 text envelope items.
		// G11c verifies Mini's image-and-audio key and lists its 12 uncovered options (+11 net).
		// Images offers Ideogram 4.6's count on its text and edit keys (−2), S2's six keys (−6), S4's six (−6), S3 Kling 4.0's (−2),
		// S5's six (−6), S6 Kling O's (−3) and S7 Wan 2.7's (−4).
		// Vendor frame bounds queue Runway Gen-4.5, Seedance 1.0 Pro and Wan 2.6's text (−12), with
		// Seedance's 1080p held over the caps, and model-page notes Kling 2.5 Turbo Pro and 2.6's (−8).
		// Runway's four text ratios Runway does not size are held items (+4).
		const measured = coverage({ rows });
		expect(
			measured.items.filter(
				(item) => item.state !== "verified" && item.state !== "contract-covered",
			),
		).toHaveLength(
			1846 +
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
				5 -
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
	});
});

describe("T6: the input-following rows with a ratio", () => {
	const t6 = [
		["flux-3-max/image-to-video", ff],
		["flux-3-max/image-to-video", flf],
		["flux-3/image-to-video", ff],
		["flux-3/first-last-frame-to-video", flf],
		["ltx-2.5-fast", ff],
		["ltx-2.5-fast", flf],
		["ltx-2.5-pro", ff],
		["ltx-2.5-pro", flf],
		["seedance-2-mini", ff],
		["seedance-2-mini", flf],
		["wan2.7-image-to-video", ff],
		["wan2.7-image-to-video", flf],
		["wan3.0-image-to-video", ff],
		["wan3.0-image-to-video", flf],
		["wan3.0-prime-image-to-video", ff],
		["wan3.0-prime-image-to-video", flf],
		["seedance-2", ff],
		["seedance-2-fast", ff],
		["seedance-2-fast", flf],
	] as const;
	const verdict = (model: string, operation: string, cell: Record<string, string>) => {
		const entry = frameRow(model, operation);
		const held = entry.cells?.held.find((candidate) =>
			Object.entries(cell).every(([wire, value]) => candidate.cell[wire] === value),
		);
		if (held) return held.state === "unknown" ? "W" : held.envelope ? "E" : "P";
		return entry.cells?.offered.some((candidate) =>
			Object.entries(cell).every(([wire, value]) => candidate[wire] === value),
		)
			? "offered"
			: "absent";
	};

	// 21 until Veo 3.1 Fast's and Quality's first and last frames left at their retirement (2026-12-10).
	test("its 19 keys queue, each following the starting frame", () => {
		expect(t6).toHaveLength(19);
		for (const [model, operation] of t6) expect(frameRow(model, operation).following).toBe(true);
	});

	test("ratio cells at in-bound tiers; 1080p and above held W, E or codec", () => {
		// Flux 3: 720p offered at each ratio; its stated 1080p frames over D6 are E, those that fit W.
		for (const model of ["flux-3/image-to-video"]) {
			expect(verdict(model, ff, { resolution: "720p", aspect_ratio: "21:9" })).toBe("offered");
			for (const ratio of ["21:9", "2:1", "16:9", "9:16"])
				expect(verdict(model, ff, { resolution: "1080p", aspect_ratio: ratio })).toBe("E");
			for (const ratio of ["4:3", "1:1", "3:4"])
				expect(verdict(model, ff, { resolution: "1080p", aspect_ratio: ratio })).toBe("W");
		}
		const held = frameRow("flux-3/image-to-video", ff).cells?.held.find(
			({ cell }) => cell.resolution === "1080p" && cell.aspect_ratio === "21:9",
		);
		expect(held?.reason).toEndWith("(text-mode frame; image mode follows the starting frame)");
		// Seedance 2's first frame at 1080p: three E, four W (its stated 16:9, 9:16 and 1:1 fit D6).
		const at1080 = ["auto", "1:1", "21:9", "4:3", "3:4", "16:9", "9:16"].map((ratio) =>
			verdict("seedance-2", ff, { resolution: "1080p", aspect_ratio: ratio }),
		);
		expect(at1080).toEqual(["W", "W", "E", "E", "E", "W", "W"]);
		expect(verdict("seedance-2", ff, { resolution: "4k", aspect_ratio: "16:9" })).toBe("P");
		expect(verdict("seedance-2", ff, { resolution: "480p", aspect_ratio: "21:9" })).toBe("offered");
	});

	test("quoted auto is offered on Flux 3 Max and LTX at 720p, and W elsewhere", () => {
		expect(
			verdict("flux-3-max/image-to-video", ff, { resolution: "720p", aspect_ratio: "auto" }),
		).toBe("offered");
		expect(verdict("flux-3/image-to-video", ff, { resolution: "720p", aspect_ratio: "auto" })).toBe(
			"W",
		);
		for (const model of ["ltx-2.5-fast", "ltx-2.5-pro"])
			expect(verdict(model, ff, { resolution: "720p", aspect_ratio: "auto" })).toBe("offered");
		expect(verdict("seedance-2-mini", ff, { resolution: "720p", aspect_ratio: "auto" })).toBe("W");
	});

	test("Wan 3.0's adaptive follows the first frame in both frame modes, on Alibaba Cloud's words", () => {
		// Poyo.ai states no frame for `adaptive`; Alibaba Cloud's guide says the model matches the
		// first frame's aspect ratio in each I2V mode, so the tier's shape bound applies.
		for (const model of ["wan3.0-image-to-video", "wan3.0-prime-image-to-video"])
			for (const operation of [ff, flf]) {
				for (const resolution of ["480p", "720p"])
					expect(verdict(model, operation, { resolution, aspect_ratio: "adaptive" })).toBe(
						"offered",
					);
				// Only the vendor's value at its tiers: `auto`, or a tier its pages do not state, stays held.
				const record = followingRecord(model, operation);
				if (!record) throw new Error(`${model} ${operation} follows nothing`);
				for (const cell of [
					{ resolution: "720p", aspect_ratio: "auto" },
					{ resolution: "540p", aspect_ratio: "adaptive" },
				])
					expect(cellVerdict(model, cell, {}, operation).state).toBe("unknown");
				// No starting-frame shape fits Gallery at 1080p, so that tier stays held.
				expect(verdict(model, operation, { resolution: "1080p", aspect_ratio: "adaptive" })).toBe(
					"W",
				);
				expect([...new Set(record.autoSources?.map(({ url }) => url))]).toEqual([
					"https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-guide",
				]);
			}
	});

	test("LTX frame keys hold 1080p × auto, and Fast's 1440p and 4k × auto, as unknown; its text is unchanged", () => {
		for (const operation of [ff, flf]) {
			expect(verdict("ltx-2.5-pro", operation, { resolution: "1080p", aspect_ratio: "auto" })).toBe(
				"W",
			);
			for (const resolution of ["1080p", "1440p", "4k"])
				expect(verdict("ltx-2.5-fast", operation, { resolution, aspect_ratio: "auto" })).toBe("W");
			for (const resolution of ["1440p", "4k"])
				expect(verdict("ltx-2.5-fast", operation, { resolution, aspect_ratio: "16:9" })).toBe("E");
		}
		// Text-to-video still reads auto as 16:9 (its own note).
		expect(
			frameRow("ltx-2.5-fast", "text-to-video").cells?.offered.some(
				(cell) => cell.aspect_ratio === "auto" && cell.resolution === "1080p",
			),
		).toBe(true);
	});

	test("Veo 3.1 Fast's and Quality's first and last frames left at their retirement (2026-12-10)", () => {
		for (const model of ["veo3.1-fast", "veo3.1-quality"])
			expect(() => frameRow(model, flf)).toThrow(`${model} ${flf} does not queue.`);
	});

	test("Wan's frame prompts are optional; LTX's stay required", () => {
		for (const model of [
			"wan2.7-image-to-video",
			"wan3.0-image-to-video",
			"wan3.0-prime-image-to-video",
		])
			for (const operation of [ff, flf])
				expect(frameRow(model, operation).prompt.optional).toBe(true);
		for (const model of ["ltx-2.5-fast", "ltx-2.5-pro"])
			expect(frameRow(model, ff).prompt.optional).toBeUndefined();
	});

	test("LTX Fast's frame modes keep its fps and duration combinations", () => {
		const combinations = frameRow("ltx-2.5-fast", ff).combinations;
		expect(combinations).toContainEqual({
			when: { fps: 48 },
			refuses: { duration: [12, 14, 16, 18, 20] },
		});
		expect(combinations).toContainEqual({
			when: { resolution: "1440p" },
			refuses: { duration: [12, 14, 16, 18, 20] },
		});
	});

	test("D4 on Flux 3 Max and both LTX: closed-absent, after the acknowledgement", () => {
		for (const model of ["flux-3-max/image-to-video", "ltx-2.5-fast", "ltx-2.5-pro"])
			expect(frameRow(model, ff).d4.d4).toBe("closed-absent");
	});

	test("the picker lists each frame operation T6 queues", () => {
		const picker = pickerRows(rows);
		const queue = (model: string) => picker.find((entry) => entry.model === model)?.queue;
		expect(queue("wan3.0-image-to-video")).toEqual([ff, flf]);
		expect(queue("flux-3/image-to-video")).toEqual([ff]);
		expect(queue("ltx-2.5-fast")).toEqual(["text-to-video", ff, flf]);
		expect(queue("veo3.1-fast")).toBeUndefined();
		// T7 adds its first and last frame as an explicit-ratio row.
		// Runway's and BytePlus' pages add its reference mode (2026-12-10).
		expect(queue("seedance-2")).toEqual(["text-to-video", ff, flf, "reference-to-video"]);
	});

	test("T6's figure was 1,848; T7 removes 17 (see below)", () => {
		// G8b T3 then narrows reference mode (−10), T4 counts its unsent inputs (+59), T6 queues
		// five reference keys (−30) and T7 four more (−16). G11a covers the ToAPIs Mini text
		// operation (−1) and records seven uncovered items (+7). G11b adds 12 for two frame keys.
		// G11c adds four held keys, fourteen pending options and two held outputs (+20). Provider
		// scoping removes one leaked ToAPIs image-reference obligation. Mini’s full video range
		// removes one pending item. Its text scalar slice verifies seed, watermark and fixed
		// duration, with Auto held (−2 net). G14a removes one H3 Max text envelope item.
		// Kling removes two pending items. G14b removes two Seedance 2 text envelope items.
		// G11c verifies Mini's image-and-audio key and lists its 12 uncovered options (+11 net).
		// Images offers Ideogram 4.6's count on its text and edit keys (−2), S2's six keys (−6), S4's six (−6), S3 Kling 4.0's (−2),
		// S5's six (−6), S6 Kling O's (−3) and S7 Wan 2.7's (−4).
		// Vendor frame bounds queue Runway Gen-4.5, Seedance 1.0 Pro and Wan 2.6's text (−12), with
		// Seedance's 1080p held over the caps, and model-page notes Kling 2.5 Turbo Pro and 2.6's (−8).
		// Runway's four text ratios Runway does not size are held items (+4).
		const measured = coverage({ rows });
		expect(
			measured.items.filter(
				(item) => item.state !== "verified" && item.state !== "contract-covered",
			),
		).toHaveLength(
			1848 -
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
				5 -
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
	});
});

describe("each frame record and ratio note stales with its source", () => {
	test("a changed digest or quote on any record leaves it unbound, so derivation fails", () => {
		const following = inputFollowing;
		for (const record of following) {
			const moved = { ...record, source: { ...record.source, sha256: "0".repeat(64) } };
			expect(
				staleBindings(rows, [], [], [], [], pinned.pages, [], [], [moved as never], []),
			).toEqual([`${record.model} ${record.operations.join(", ")} (frame record)`]);
			if (record.source.quote) {
				const changed = {
					...record,
					source: { ...record.source, quote: `${record.source.quote} (changed)` },
				};
				expect(
					staleBindings(rows, [], [], [], [], pinned.pages, [], [], [changed as never], []),
				).toHaveLength(1);
			}
		}
		for (const note of explicitRatios) {
			// A vendor's pages do not reproduce, so its record stales when its words leave them.
			const { source } = note;
			const moved =
				source.kind === "vendor"
					? {
							...note,
							source: {
								...source,
								sources: source.sources.map((page) => ({ ...page, quote: "changed" })),
							},
						}
					: { ...note, source: { ...source, sha256: "0".repeat(64) } };
			expect(
				staleBindings(rows, [], [], [], [], pinned.pages, [], [], [], [moved as never]),
			).toEqual([`${note.model} ${note.operations.join(", ")} (ratio note)`]);
			const changed = {
				...note,
				source: { ...note.source, quote: `${note.source.quote} (changed)` },
			};
			expect(
				staleBindings(rows, [], [], [], [], pinned.pages, [], [], [], [changed as never]),
			).toHaveLength(1);
		}
		expect(staleBindings(rows)).toEqual([]);
	});

	test("only a ratio record may omit its quote; a schema record without one is unbound", () => {
		const schema = inputFollowing.find((record) => record.source.kind === "schema");
		if (schema?.source.kind !== "schema") throw new Error("no schema record");
		const unquoted = { ...schema, source: { ...schema.source, quote: "" } };
		expect(staleBindings(rows, [], [], [], [], pinned.pages, [], [], [unquoted], [])).toEqual([
			`${schema.model} ${schema.operations.join(", ")} (frame record)`,
		]);
		const ratio = inputFollowing.find(
			(record) => record.source.kind === "ratio" && !record.source.quote,
		);
		expect(ratio).toBeDefined();
		expect(staleBindings(rows, [], [], [], [], pinned.pages, [], [], [ratio as never], [])).toEqual(
			[],
		);
	});
});

describe("T7: the explicit-ratio rows", () => {
	test("Gemini first frames quote the OpenAPI input's ratio description; the rest the page's frame-mode example", () => {
		const gemini = explicitRatios.filter(
			({ model, operations }) => model.startsWith("gemini") && operations.includes(ff),
		);
		expect(
			gemini.map(({ source }) => [
				source.kind,
				"source" in source && source.source,
				"sha256" in source && source.sha256,
			]),
		).toEqual([
			["schema", "rest", "cfd55ec1a364f53c50f254007b598c8fd42752bd69263ac7ebb0230d936aa171"],
			["schema", "rest", "2ba54285b21efbfc23ce5128584e03f227851d7888c4f795440307e7f7d567ba"],
		]);
		// G8's frame records; G8b's reference records have their own tests.
		const pageNotes = explicitRatios.filter(
			({ source, operations }) =>
				source.kind === "page" && !operations.includes("reference-to-video"),
		);
		expect(pageNotes.map(({ model, operations }) => `${model} ${operations.join(",")}`)).toEqual([
			`gemini-omni-1.1-flash ${flf}`,
			`gemini-omni-1.2-flash ${flf}`,
			`seedance-2 ${flf}`,
		]);
		for (const note of pageNotes) {
			const page = pageReviews.pages.find(
				(entry) => entry.url === (note.source as { url: string }).url,
			) as { ratios?: Record<string, Record<string, string>> } | undefined;
			for (const operation of note.operations) {
				const text = page?.ratios?.[note.model]?.[operation] ?? "";
				expect(text).toContain(note.source.quote as string);
				expect(text).toMatch(/"image_urls": \[\s*"/);
				expect(text).toMatch(/"aspect_ratio": "16:9"/);
			}
		}
	});

	test("their cells read as text cells, narrowed per operation, with no framing statement", () => {
		for (const model of ["gemini-omni-1.1-flash", "gemini-omni-1.2-flash"])
			for (const operation of [ff, flf]) {
				const entry = frameRow(model, operation);
				expect(entry.following).toBeUndefined();
				expect(entry.d4.d4).toBe("closed-absent");
				expect(entry.cells?.held.map(({ cell }) => cell.resolution)).toEqual(["4k", "4k"]);
			}
		// Gemini 1.2 takes at most 10 s with a last frame, 15 s with a first frame alone.
		expect(
			frameRow("gemini-omni-1.2-flash", flf).fields.find(({ wire }) => wire === "duration")?.max,
		).toBe(10);
		expect(
			frameRow("gemini-omni-1.2-flash", ff).fields.find(({ wire }) => wire === "duration")?.max,
		).toBe(15);
		// Seedance 2's first and last frame: its 4k cells are D6 codec cells, its stated 1080p frames
		// read as text; its first frame keeps T6's input-following cells.
		const seedance = frameRow("seedance-2", flf);
		expect(seedance.following).toBeUndefined();
		expect(
			seedance.cells?.held
				.filter(({ cell }) => cell.resolution === "4k")
				.every(({ reason }) => reason.startsWith("D6 codec")),
		).toBe(true);
		expect(
			seedance.cells?.offered.some(
				(cell) => cell.resolution === "1080p" && cell.aspect_ratio === "16:9",
			),
		).toBe(true);
		expect(frameRow("seedance-2", ff).following).toBe(true);
	});

	test("T7's figure: 1,831", () => {
		// G8b T3 then narrows reference mode (−10), T4 counts its unsent inputs (+59), T6 queues
		// five reference keys (−30) and T7 four more (−16). G11a covers the ToAPIs Mini text
		// operation (−1) and records seven uncovered items (+7). G11b adds 12 for two frame keys.
		// G11c adds four held keys, fourteen pending options and two held outputs (+20). Provider
		// scoping removes one leaked ToAPIs image-reference obligation. Mini’s full video range
		// removes one pending item. Its text scalar slice verifies seed, watermark and fixed
		// duration, with Auto held (−2 net). G14a removes one H3 Max text envelope item.
		// Kling removes two pending items. G14b removes two Seedance 2 text envelope items.
		// G11c verifies Mini's image-and-audio key and lists its 12 uncovered options (+11 net).
		// Images offers Ideogram 4.6's count on its text and edit keys (−2), S2's six keys (−6), S4's six (−6), S3 Kling 4.0's (−2),
		// S5's six (−6), S6 Kling O's (−3) and S7 Wan 2.7's (−4).
		// Vendor frame bounds queue Runway Gen-4.5, Seedance 1.0 Pro and Wan 2.6's text (−12), with
		// Seedance's 1080p held over the caps, and model-page notes Kling 2.5 Turbo Pro and 2.6's (−8).
		// Runway's four text ratios Runway does not size are held items (+4).
		const measured = coverage({ rows });
		expect(
			measured.items.filter(
				(item) => item.state !== "verified" && item.state !== "contract-covered",
			),
		).toHaveLength(
			// S9: the Kling series' four pending items leave and two join question 11 (−2).
			1831 -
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
				5 -
				2 -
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
	});
});
