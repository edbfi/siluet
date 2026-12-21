import { describe, expect, test } from "bun:test";
import catalog from "../../../../../../../scripts/media-catalog/sources/poyo-695a325.json";
import { explicitFrame, labelFrame } from "../../../../../shared/video-studio/frame-geometry";
import { frameBounds } from "./bounds";
import type { FrameBound } from "./evidence";
import { explicitRatios } from "./explicit-ratios";
import { inputFollowing } from "./input-following";
import { statedFrames } from "./stated-frames";
import { codecReason, labelNotes, textAutoNotes } from "./tiers";
import { cellVerdict } from "./verdict";

test.each([
	["kling-3.0-turbo/standard", "2:5 and 5:2", "ToAPIs"],
	["kling-2.1/standard", "3:8 and 8:3", "Kie.ai"],
	["kling-o3/standard", "3:8 and 8:3", "Runway"],
])("%s uses its host’s frame rule only for an empty starting cell", (model, shape, source) => {
	const mode = "first-frame-to-video";
	expect(cellVerdict(model, {}, {}, mode)).toMatchObject({
		state: "offered",
		basis: { kind: "first-frame", shape, source },
	});
	expect(cellVerdict(model, { resolution: "720p" }, {}, mode).state).toBe("unknown");
	expect(cellVerdict(model, { aspect_ratio: "1:1" }, {}, mode).state).toBe("unknown");
});
test.each(["kling-3.0/standard", "kling-o3/standard"])(
	"%s paired frames use the fixed tier only for an empty cell",
	(model) => {
		const mode = "first-and-last-frame-to-video";
		expect(cellVerdict(model, {}, {}, mode)).toMatchObject({
			state: "offered",
			basis: { kind: "following", shape: "3:8 and 8:3" },
		});
		expect(cellVerdict(model, { resolution: "720p" }, {}, mode).state).toBe("unknown");
		expect(cellVerdict(model, { aspect_ratio: "1:1" }, {}, mode).state).toBe("unknown");
	},
);
test("Hailuo 2.3 offers only the two exact text tiers without claiming a pixel size", () => {
	for (const resolution of ["768p", "1080p"]) {
		expect(cellVerdict("hailuo-2.3", { resolution })).toEqual({
			state: "offered",
			basis: { kind: "tier" },
		});
	}
	const invalid: Record<string, string>[] = [
		{},
		{ resolution: "720p" },
		{ resolution: "1080P" },
		{ resolution: "768p", aspect_ratio: "16:9" },
	];
	for (const cell of invalid) expect(cellVerdict("hailuo-2.3", cell).state).toBe("unknown");
});

test("Hailuo 2.3 uses Leonardo’s starting image rule only for explicit 768p", () => {
	const mode = "first-frame-to-video";
	const cell = { resolution: "768p" };
	expect(cellVerdict("hailuo-2.3", cell, {}, mode)).toEqual({
		state: "offered",
		frame: { width: 1920, height: 768 },
		basis: { kind: "first-frame", shape: "2:5 and 5:2", source: "Leonardo" },
	});
	const invalid: Record<string, string>[] = [
		{},
		{ resolution: "768P" },
		{ resolution: "1080p" },
		{ ...cell, ratio: "auto" },
		{ ...cell, aspect_ratio: "1:1" },
	];
	for (const value of invalid)
		expect(cellVerdict("hailuo-2.3", value, {}, mode).state).toBe("unknown");
	expect(cellVerdict("hailuo-2.3", cell, {}, "first-and-last-frame-to-video").state).toBe(
		"unknown",
	);
	expect(cellVerdict("hailuo-2.3", cell, { firstFrames: {} }, mode).state).toBe("unknown");
});

describe("label readings", () => {
	test("tier × ratio, case-insensitive, with explicit frames read as frames", () => {
		expect(labelFrame("1080p", "16:9")).toEqual({ width: 1920, height: 1080 });
		expect(labelFrame("768p", "21:9")).toEqual({ width: 1792, height: 768 });
		expect(labelFrame("1080P", "16:9")).toEqual(labelFrame("1080p", "16:9"));
		expect(explicitFrame("832*480")).toEqual({ width: 832, height: 480 });
		expect(cellVerdict("wan2.5-text-to-video", { aspect_ratio: "832*480" })).toMatchObject({
			state: "offered",
			frame: { width: 832, height: 480 },
			basis: { kind: "explicit" },
		});
	});
	test("1080P and 1080p are one cell on h3-max-turbo", () => {
		expect(cellVerdict("h3-max-turbo", { resolution: "1080P", aspect_ratio: "21:9" })).toEqual(
			cellVerdict("h3-max-turbo", { resolution: "1080p", aspect_ratio: "21:9" }),
		);
	});
	test("h3-max-turbo 1080p 4:3 and 3:4 are offered on their label, with Turbo's own words", () => {
		for (const [ratio, width, height] of [
			["4:3", 1440, 1080],
			["3:4", 1080, 1440],
		] as const) {
			const verdict = cellVerdict("h3-max-turbo", { resolution: "1080p", aspect_ratio: ratio });
			expect(verdict).toMatchObject({ state: "offered", frame: { width, height } });
			expect(verdict.state === "offered" && verdict.basis).toEqual({
				kind: "label",
				note: labelNotes[0],
			});
		}
		expect(labelNotes[0].quote).toBe("1080p (latent upscaled refinement)");
	});
});

describe("stated frames win over labels", () => {
	test("Flux 3 1080p 16:9 is 1920×1088, over the caps", () => {
		expect(
			cellVerdict("flux-3/text-to-video", { resolution: "1080p", aspect_ratio: "16:9" }),
		).toMatchObject({ state: "envelope", frame: { width: 1920, height: 1088 } });
	});
	test("H3 Max 1080p 21:9 is offered for text and held for references", () => {
		const cell = { resolution: "1080p", aspect_ratio: "21:9" };
		const frame = { width: 2200, height: 942 };
		expect(cellVerdict("h3-max", cell)).toMatchObject({
			state: "offered",
			frame,
			basis: { kind: "stated" },
		});
		expect(cellVerdict("h3-max", cell, {}, "reference-to-video")).toMatchObject({
			state: "envelope",
			frame,
		});
		expect(cellVerdict("h3-max", cell, { stated: [] }).state).toBe("unknown");
		const record = statedFrames.find((entry) => entry.models.includes("h3-max"));
		if (!record) throw new Error("Missing documented H3 Max frame");
		expect(cellVerdict("h3-max", cell, { stated: [{ ...record, width: 2196 }] })).toMatchObject({
			state: "envelope",
			frame: { width: 2196, height: 942 },
		});
	});
	test("H3 Max and MAGI-2 use the selected tier when only another ratio has stated dimensions", () => {
		for (const model of ["h3-max", "magi-2"])
			for (const ratio of ["1:1", "16:9", "9:16", "4:3", "3:4"])
				expect(cellVerdict(model, { resolution: "1080p", aspect_ratio: ratio }).state).toBe(
					"offered",
				);
	});
	test("an over-cap cell is held with the envelope only on a stated frame, otherwise unknown", () => {
		expect(cellVerdict("veo3.1-lite", { resolution: "4k", aspect_ratio: "16:9" }).state).toBe(
			"envelope",
		);
		expect(cellVerdict("veo3.1-lite", { resolution: "4k", aspect_ratio: "9:16" })).toMatchObject({
			state: "unknown",
			question: 11,
		});
		expect(
			cellVerdict("pixverse-v6-max", { resolution: "1080p", aspect_ratio: "21:9" }).state,
		).toBe("unknown");
	});
	test("auto is unknown unless a text-16:9 note exists", () => {
		expect(
			cellVerdict("ltx-2.5-fast", { resolution: "1080p", aspect_ratio: "auto" }),
		).toMatchObject({
			state: "offered",
			frame: { width: 1920, height: 1080 },
		});
		expect(cellVerdict("ltx-2.5-fast", { resolution: "4k", aspect_ratio: "auto" })).toMatchObject({
			state: "envelope",
			frame: { width: 3840, height: 2160 },
		});
		expect(
			cellVerdict("flux-3/text-to-video", { resolution: "720p", aspect_ratio: "auto" }).state,
		).toBe("unknown");
		expect(
			cellVerdict("wan3.0-text-to-video", { resolution: "480p", aspect_ratio: "adaptive" }).state,
		).toBe("unknown");
		// The note reads `auto` alone, in any case, as 16:9; another named ratio stays unknown.
		expect(
			cellVerdict("ltx-2.5-fast", { resolution: "1080p", aspect_ratio: "AUTO" }),
		).toMatchObject({ state: "offered", frame: { width: 1920, height: 1080 } });
		expect(
			cellVerdict("ltx-2.5-fast", { resolution: "1080p", aspect_ratio: "adaptive" }),
		).toMatchObject({ state: "unknown", reason: "1080p × adaptive: no stated frame" });
	});
	test("each text-16:9 note quotes its row's aspect_ratio description", () => {
		for (const note of textAutoNotes) {
			const entry = catalog.entries.find((candidate) => candidate.model_id === note.model);
			const description = (
				(entry?.input_schema.properties ?? {}) as Record<string, { description?: string }>
			).aspect_ratio?.description;
			expect(description).toContain(note.quote);
		}
	});
	test("each provenance has its shape; the rendered H3 Max record has no sha256", () => {
		for (const frame of statedFrames)
			for (const source of frame.sources)
				if ("clip" in source) {
					expect(source.moovSha256).toMatch(/^[0-9a-f]{64}$/);
					expect(source.measuredAt).toMatch(/^\d{4}-\d\d-\d\d$/);
				} else {
					expect(source.url).toMatch(/^https:\/\//);
					expect(source.accessedAt).toMatch(/^\d{4}-\d\d-\d\d$/);
					expect(source.quote.length).toBeGreaterThan(0);
				}
		const h3 = statedFrames.find((frame) => frame.models.includes("h3-max"));
		expect(h3?.sources).toEqual([
			{
				url: "https://poyo.ai/models/minimax-h3-max",
				accessedAt: "2026-11-28",
				quote: "The 1080p tier returned a 2200 × 942 widescreen file.",
			},
		]);
	});
});

describe("stated frames over D6 stay Review-only", () => {
	test("each cell is refused on its stated frame, not its label reading", () => {
		for (const [model, ratio, width, height] of [
			["flux-3/text-to-video", "16:9", 1920, 1088],
			["flux-3/text-to-video", "9:16", 1088, 1920],
			["flux-3/text-to-video", "21:9", 2176, 928],
			["flux-3/text-to-video", "2:1", 2016, 1024],
			["seedance-2", "4:3", 1664, 1248],
			["seedance-2", "3:4", 1248, 1664],
		] as const)
			expect(cellVerdict(model, { resolution: "1080p", aspect_ratio: ratio })).toMatchObject({
				state: "envelope",
				frame: { width, height },
				basis: { kind: "stated" },
			});
	});
});

describe("D6 codec cells stay Review-only", () => {
	test("Seedance 2.5 1080p and 4k and Seedance 2 4k are codec cells, never frames", () => {
		for (const [model, resolution, ratio] of [
			["seedance-2.5", "1080p", "16:9"],
			["seedance-2.5", "1080p", "1:1"],
			["seedance-2.5", "4k", "21:9"],
			["seedance-2", "4k", "16:9"],
			["seedance-2", "4k", "auto"],
		] as const)
			expect(cellVerdict(model, { resolution, aspect_ratio: ratio })).toEqual({
				state: "codec",
				reason: codecReason,
			});
		expect(cellVerdict("seedance-2.5", { resolution: "720p", aspect_ratio: "16:9" }).state).toBe(
			"offered",
		);
	});
	test("kling-4.0 hdr is refused at every tier and ratio", () => {
		for (const resolution of ["720p", "1080p", "4k"])
			for (const ratio of ["auto", "16:9", "9:16", "1:1", "21:9"])
				expect(
					cellVerdict("kling-4.0", { resolution, aspect_ratio: ratio, dynamic_range: "hdr" }).state,
				).toBe("codec");
		expect(cellVerdict("kling-4.0", { dynamic_range: "hdr" }).state).toBe("codec");
		// A case-only alias of a codec value is the same cell.
		expect(cellVerdict("kling-4.0", { dynamic_range: "HDR" }).state).toBe("codec");
		expect(cellVerdict("seedance-2", { resolution: "4K", aspect_ratio: "16:9" }).state).toBe(
			"codec",
		);
	});
});

describe("rows without a ratio or tier field need a recorded bound", () => {
	const bound: FrameBound = {
		model: "seedance-1.0-pro",
		tier: "720p",
		edge: 1504,
		area: 962_560,
		sources: [{ url: "https://example.test/bound", accessedAt: "2026-11-27", quote: "bound" }],
	};
	test("without a bound the cell is unknown; with one it is offered or held", () => {
		expect(cellVerdict("seedance-1.0-pro", { resolution: "720p" }, { bounds: [] })).toMatchObject({
			state: "unknown",
			question: 11,
		});
		expect(cellVerdict("seedance-1.0-pro", { resolution: "720p" }, { bounds: [bound] }).state).toBe(
			"offered",
		);
		expect(
			cellVerdict(
				"seedance-1.0-pro",
				{ resolution: "1080p" },
				{ bounds: [{ ...bound, tier: "1080p", edge: 2176, area: 2_088_960 }] },
			).state,
		).toBe("envelope");
		const none = { bounds: [], stated: [] };
		expect(cellVerdict("runway-gen-4.5", { aspect_ratio: "16:9" }, none).state).toBe("unknown");
		expect(cellVerdict("kling-3.0/4K", {}, none).state).toBe("unknown");
		expect(cellVerdict("kling-o3/4K", { aspect_ratio: "16:9" }, none).state).toBe("unknown");
	});
});

describe("text rows without a ratio or tier field take their vendor's documented frames", () => {
	const verdict = (model: string, cell: Record<string, string> = {}) => cellVerdict(model, cell);
	test("Runway Gen-4.5: the two documented text ratios are offered, and Poyo.ai's other four held", () => {
		for (const aspect_ratio of ["16:9", "9:16"])
			expect(verdict("runway-gen-4.5", { aspect_ratio })).toMatchObject({
				state: "offered",
				basis: { kind: "bound" },
			});
		for (const aspect_ratio of ["4:3", "3:4", "1:1", "21:9"])
			expect(verdict("runway-gen-4.5", { aspect_ratio })).toMatchObject({
				state: "unknown",
				question: 11,
			});
	});
	test("Seedance 1.0 Pro: 720p is offered, and 1080p's 1920×1088 and 2176×928 hold it over the caps", () => {
		expect(verdict("seedance-1.0-pro", { resolution: "720p" }).state).toBe("offered");
		expect(verdict("seedance-1.0-pro", { resolution: "1080p" })).toMatchObject({
			state: "envelope",
			basis: { kind: "bound" },
		});
	});
	test("Wan 2.6: 720p and 1080p are offered, 1080p exactly at the caps", () => {
		expect(verdict("wan2.6-text-to-video", { resolution: "720p" }).state).toBe("offered");
		expect(verdict("wan2.6-text-to-video", { resolution: "1080p" })).toMatchObject({
			state: "offered",
			frame: { width: 1920, height: 1080 },
		});
	});
	test("Kling: each stated tier is offered on every ratio", () => {
		// 2.5 Turbo Pro's row offers no ratio today, so its one cell omits it and takes Kling's default.
		for (const model of [
			"kling-2.5-turbo-pro",
			"kling-2.6",
			"kling-3.0-turbo/pro",
			"kling-3.0-turbo/standard",
			"kling-3.0/pro",
			"kling-3.0/standard",
		])
			for (const cell of [
				...(model === "kling-2.5-turbo-pro" ? [{}] : []),
				...["16:9", "9:16", "1:1"].map((aspect_ratio) => ({ aspect_ratio })),
			])
				expect([model, verdict(model, cell).state]).toEqual([model, "offered"]);
		expect(verdict("kling-3.0-turbo/standard", { aspect_ratio: "16:9" })).toMatchObject({
			frame: { width: 1280, height: 720 },
		});
	});
	test("a cell without a ratio takes a ratio-scoped bound only at the source's documented default", () => {
		// Runway's text API requires `ratio`: a re-pin that dropped it would leave no frame to read.
		expect(verdict("runway-gen-4.5")).toMatchObject({ state: "unknown", question: 11 });
		expect(verdict("kling-2.5-turbo-pro")).toMatchObject({
			state: "offered",
			basis: { kind: "bound" },
		});
		const scoped = frameBounds.find((bound) => bound.model === "kling-2.5-turbo-pro");
		if (!scoped) throw new Error("no kling-2.5-turbo-pro bound");
		const { defaultRatio: _, ...withoutDefault } = scoped;
		expect(cellVerdict("kling-2.5-turbo-pro", {}, { bounds: [withoutDefault] }).state).toBe(
			"unknown",
		);
	});
	test("each bound's default ratio is one of its ratios, in its source's words", () => {
		const defaults = frameBounds.filter((bound) => bound.defaultRatio !== undefined);
		expect(defaults.map((bound) => bound.model)).toEqual(["kling-2.5-turbo-pro"]);
		for (const { defaultRatio, ratios, sources } of defaults) {
			expect(ratios).toContain(defaultRatio);
			expect(sources.some((source) => source.quote.includes(`| No | \`${defaultRatio}\` |`))).toBe(
				true,
			);
		}
	});
	test("Kling: a ratio its source does not document stays unknown on the bound", () => {
		for (const model of [
			"kling-2.5-turbo-pro",
			"kling-2.6",
			"kling-3.0-turbo/pro",
			"kling-3.0-turbo/standard",
			"kling-3.0/pro",
			"kling-3.0/standard",
		])
			for (const aspect_ratio of ["21:9", "auto"])
				expect([model, aspect_ratio, verdict(model, { aspect_ratio }).state]).toEqual([
					model,
					aspect_ratio,
					"unknown",
				]);
	});
	test("Kling 3.0's pro and standard bounds also take Runway's text sizes for the same models", () => {
		const runway = (model: string) =>
			frameBounds
				.find((bound) => bound.model === model)
				?.sources.find((source) => source.url === "https://docs.dev.runwayml.com/api.md")?.quote;
		expect(runway("kling-3.0/pro")).toContain("`1920:1080`, `1080:1920`, `1440:1440`");
		expect(runway("kling-3.0/standard")).toContain("`1280:720`, `720:1280`, `960:960`");
	});
	test("Kling's 4K IDs are held over the caps on every cell", () => {
		expect(verdict("kling-3.0/4K")).toMatchObject({ state: "envelope", basis: { kind: "bound" } });
		for (const aspect_ratio of ["16:9", "9:16", "1:1"])
			expect(verdict("kling-o3/4K", { aspect_ratio })).toMatchObject({
				state: "envelope",
				basis: { kind: "stated" },
			});
	});
	test("Kling O3's pro and standard take Runway's O3 text sizes; Grok Imagine stays unknown", () => {
		// Kling's own pages never say "O3", so only a host's O3 entries bind these IDs.
		for (const [model, runwayModel, edge, area] of [
			["kling-o3/pro", "klingO3_pro", 1920, 1920 * 1080],
			["kling-o3/standard", "klingO3_standard", 1280, 1280 * 720],
		] as const) {
			const bound = frameBounds.find((entry) => entry.model === model);
			expect([bound?.edge, bound?.area, bound?.ratios]).toEqual([
				edge,
				area,
				["16:9", "9:16", "1:1"],
			]);
			expect(bound?.sources.map(({ quote }) => quote).join("\n")).toContain(
				`#### POST /v1/text_to_video - model \`${runwayModel}\``,
			);
			for (const aspect_ratio of ["16:9", "9:16", "1:1"])
				expect(verdict(model, { aspect_ratio })).toMatchObject({
					state: "offered",
					basis: { kind: "bound" },
				});
		}
		expect(verdict("grok-imagine", { aspect_ratio: "16:9" })).toMatchObject({
			state: "unknown",
			question: 11,
		});
	});
	test("Kling O3's pro and standard references stay frame-held; 4K's are held on Poyo.ai's own page alone", () => {
		// Runway’s image endpoint requires a starting image and cannot size reference-only requests.
		for (const model of ["kling-o3/pro", "kling-o3/standard"]) {
			expect(explicitRatios.some((entry) => entry.model === model)).toBe(false);
			for (const aspect_ratio of ["16:9", "9:16", "1:1"])
				expect(cellVerdict(model, { aspect_ratio }, {}, "image-reference-to-video")).toMatchObject({
					state: "unknown",
					question: 11,
				});
		}
		// 4K's reference cells are held on Poyo.ai's own native 4K alone; Runway's exact sizes are its
		// text endpoint's and size only the text cells.
		const poyo4K = "https://docs.poyo.ai/api-manual/video-series/kling-o3-4k.md";
		for (const aspect_ratio of ["16:9", "9:16", "1:1"]) {
			const reference = cellVerdict("kling-o3/4K", { aspect_ratio }, {}, "reference-to-video");
			expect(reference).toMatchObject({
				state: "envelope",
				frame: { width: 3840, height: 2160 },
				basis: { kind: "bound", sources: [{ url: poyo4K, quote: "Native 4K resolution output" }] },
			});
			expect(
				reference.state === "envelope" && reference.basis.kind === "bound"
					? reference.basis.sources.length
					: 0,
			).toBe(1);
		}
		expect(
			statedFrames
				.filter((frame) => frame.models.includes("kling-o3/4K"))
				.map(({ ratio, width, height, operations }) => [ratio, width, height, operations]),
		).toEqual([
			["16:9", 3840, 2160, ["text-to-video"]],
			["9:16", 2160, 3840, ["text-to-video"]],
			["1:1", 2880, 2880, ["text-to-video"]],
		]);
		expect(cellVerdict("kling-o3/4K", { aspect_ratio: "1:1" })).toMatchObject({
			state: "envelope",
			frame: { width: 2880, height: 2880 },
			basis: { kind: "stated" },
		});
		// Standard’s host guide does not qualify Pro.
		expect(cellVerdict("kling-o3/pro", {}, {}, "first-frame-to-video").state).toBe("unknown");
	});
	test("a bound only a host's pages state names the host", () => {
		expect(
			Object.fromEntries(
				frameBounds.filter((entry) => entry.host).map(({ model, host }) => [model, host]),
			),
		).toEqual({
			"kling-o3/pro": "Runway",
			"kling-o3/standard": "Runway",
			"hailuo-02": "AI/ML API",
		});
		expect(cellVerdict("hailuo-02", {})).toMatchObject({
			state: "offered",
			basis: { kind: "bound", host: "AI/ML API" },
		});
	});
	test("Seedance 2.5's frame auto follows on BytePlus' words at 480p and 720p alone", () => {
		for (const operation of ["first-frame-to-video", "first-and-last-frame-to-video"]) {
			for (const resolution of ["480p", "720p"])
				expect(
					cellVerdict("seedance-2.5", { resolution, aspect_ratio: "auto" }, {}, operation),
				).toMatchObject({ state: "offered", basis: { kind: "following" } });
			expect(
				cellVerdict("seedance-2.5", { resolution: "1080p", aspect_ratio: "auto" }, {}, operation),
			).toMatchObject({ state: "codec" });
		}
		const record = inputFollowing.find((entry) => entry.model === "seedance-2.5");
		if (!record) throw new Error("no seedance-2.5 record");
		expect(record.autoSources?.map(({ url }) => url)).toEqual([
			"https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api",
			"https://docs.poyo.ai/api-manual/video-series/seedance-2.5.md",
		]);
		const { auto: _auto, autoSources: _sources, ...poyoOnly } = record;
		expect(
			cellVerdict(
				"seedance-2.5",
				{ resolution: "720p", aspect_ratio: "auto" },
				{ following: [poyoOnly] },
				"first-frame-to-video",
			).state,
		).toBe("unknown");
	});
	test("Seedance 2.0, 2.0 Mini and 2.5 references: Runway's tiers and BytePlus' ratios, auto held", () => {
		const at = (model: string, resolution: string, aspect_ratio: string) =>
			cellVerdict(model, { resolution, aspect_ratio }, {}, "reference-to-video");
		for (const model of ["seedance-2", "seedance-2-mini", "seedance-2.5"]) {
			for (const ratio of ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"])
				expect([model, ratio, at(model, "720p", ratio).state]).toEqual([model, ratio, "offered"]);
			expect(at(model, "480p", "auto").state).toBe("unknown");
		}
		// Seedance 2's 1080p reads BytePlus' stated frames: 4:3, 3:4 and 21:9 are over the caps.
		expect(at("seedance-2", "1080p", "16:9")).toMatchObject({ state: "offered" });
		expect(at("seedance-2", "1080p", "4:3")).toMatchObject({ state: "envelope" });
		expect(at("seedance-2", "1080p", "21:9")).toMatchObject({ state: "envelope" });
		const hosted = explicitRatios.filter(
			({ source }) => source.kind === "vendor" && source.host === "Runway",
		);
		expect(hosted.map(({ model }) => model)).toEqual([
			"seedance-2",
			"seedance-2-mini",
			"seedance-2.5",
		]);
	});
	test("Hailuo 02's text takes AI/ML API's larger size as its ceiling; 02 Pro's name does not match", () => {
		expect(verdict("hailuo-02")).toMatchObject({
			state: "offered",
			frame: { width: 1920, height: 1080 },
			basis: { kind: "bound" },
		});
		expect(verdict("hailuo-02-pro")).toMatchObject({ state: "unknown", question: 11 });
		const [source] = frameBounds.find((bound) => bound.model === "hailuo-02")?.sources ?? [];
		expect(source?.quote).toContain('"enum":["minimax/hailuo-02"]');
		expect(source?.quote).toContain("1080p corresponds to 1920 x 1080 pixels");
	});
	test("each bound names its page, date and words, with full digests outside the section watches", () => {
		for (const source of frameBounds.flatMap((bound) => bound.sources)) {
			expect(source.url).toMatch(/^https:\/\//);
			expect(source.accessedAt).toMatch(/^\d{4}-\d\d-\d\d$/);
			expect(source.quote.length).toBeGreaterThan(0);
			if (source.sha256 !== undefined) expect(source.sha256).toMatch(/^[0-9a-f]{64}$/);
		}
		// BytePlus pricing repeats the Pro examples under Pro Fast. Alibaba embeds trace IDs.
		expect(
			frameBounds
				.filter((bound) => bound.sources.some((source) => !source.sha256))
				.map((bound) => bound.model),
		).toEqual([
			"seedance-1.0-pro",
			"seedance-1.0-pro",
			"wan2.6-text-to-video",
			"wan2.6-text-to-video",
		]);
	});
});
