import { describe, expect, test } from "bun:test";
import { statedFrames } from "../../src/lib/server/providers/poyo/catalog/frames/stated-frames";
import { cellVerdict } from "../../src/lib/server/providers/poyo/catalog/frames/verdict";
import { offersCell } from "../../src/lib/shared/video-studio/cells";
import { contractOptions, coverage, keyReasons, tally } from "./coverage";
import { type DerivedRow, deriveRows } from "./derive";
import { cellVerdicts, holdSentences, holds, videoCells } from "./holds";
import { crossCheck } from "./providers/poyo/verification";
import { queueRow, seedanceFrameCandidate } from "./queue-build";
import { offeredCombinations, type VerifiedOptions, verifiedOptions } from "./verified";

const rows = deriveRows();
const row = (model: string) => rows.find((candidate) => candidate.model === model) as DerivedRow;
const key = (model: string, operation = "text-to-video") =>
	({ provider: "poyo", model, route: "POST /api/generate/submit", operation }) as const;
const covered = (model: string, offered: VerifiedOptions["offered"] = {}): VerifiedOptions => ({
	key: key(model) as unknown as VerifiedOptions["key"],
	offered,
	cells: videoCells(row(model), "text-to-video"),
});

describe("every documented frame cell has one state", () => {
	test("Muse starting-frame matching needs every documented size even with a ratio selected", () => {
		const muse = row("muse-video-2");
		const operation = "first-frame-to-video";
		expect(videoCells(muse, operation).offered).toHaveLength(6);
		const stated = statedFrames.filter(
			(item) => !item.models.includes(muse.model) || item.ratio !== "21:9",
		);
		expect(videoCells(muse, operation, { stated }).offered).toEqual([]);
	});

	test.each([
		["flux-3.1/text-to-video", "text-to-video"],
		["flux-3.1-fast/text-to-video", "text-to-video"],
		["flux-3.1/image-to-video", "first-frame-to-video"],
		["flux-3.1/reference-to-video", "reference-to-video"],
	] as const)(
		"%s uses the Flux 3.1 grid and holds both oversized widescreen orientations",
		(model, operation) => {
			expect(
				cellVerdict(model, { aspect_ratio: "16:9", resolution: "720p" }, {}, operation),
			).toMatchObject({
				state: "offered",
				frame: { width: 1280, height: 704 },
				basis: { kind: "stated" },
			});
			const cells = videoCells(row(model), operation);
			const text = operation === "text-to-video";
			expect(cells.offered).toHaveLength(text ? 12 : 11);
			expect(offersCell(cells, { resolution: "720p", aspect_ratio: "auto" })).toBe(text);
			for (const [aspect_ratio, width, height] of [
				["16:9", 1920, 1088],
				["9:16", 1088, 1920],
			] as const)
				expect(
					cellVerdict(model, { aspect_ratio, resolution: "1080p" }, {}, operation),
				).toMatchObject({
					state: "envelope",
					frame: { width, height },
				});
			expect(cells.held.map(({ cell }) => [cell.aspect_ratio, cell.resolution])).toEqual([
				...(text ? [] : [["auto", "720p"]]),
				["auto", "1080p"],
				["21:9", "1080p"],
				["2:1", "1080p"],
				["16:9", "1080p"],
				["9:16", "1080p"],
				["9:21", "1080p"],
			]);
		},
	);
	test.each(["flux-3.1/text-to-video", "flux-3.1-fast/text-to-video"])(
		"%s infers independent Auto limits from all eight 720p frames",
		(model) => {
			const hd = statedFrames.filter((f) => f.models.includes(model) && f.tier === "720p");
			expect(hd.map(({ ratio, width, height }) => [ratio, width, height])).toEqual([
				["16:9", 1280, 704],
				["9:16", 704, 1280],
				["1:1", 960, 960],
				["21:9", 1440, 608],
				["2:1", 1344, 672],
				["4:3", 1088, 800],
				["3:4", 800, 1088],
				["9:21", 608, 1440],
			]);
			const auto = { resolution: "720p", aspect_ratio: "auto" };
			expect(cellVerdict(model, auto, {}, "text-to-video")).toMatchObject({
				state: "offered",
				basis: { kind: "bound", edge: 1440, area: 921600 },
			});
			// A missing interior frame leaves both maxima unchanged.
			const stated = statedFrames.filter((f) => f !== hd[0]);
			expect(offersCell(videoCells(row(model), "text-to-video", { stated }), auto)).toBeFalse();
		},
	);
	test("a field dropped for an operation is left out of its combinations", () => {
		expect(videoCells(row("hailuo-02"), "text-to-video").fields).toEqual([]);
		expect(videoCells(row("hailuo-02"), "first-frame-to-video").fields).toEqual(["resolution"]);
		expect(videoCells(row("veo3.1-lite-official"), "text-to-video").fields).toEqual([
			"aspect_ratio",
			"resolution",
		]);
	});
	test("h3-max-turbo 1080P 21:9 is the held 1080p cell, whose item covers both values", () => {
		const cells = videoCells(row("h3-max-turbo"), "text-to-video");
		expect(cells.held).toEqual([
			{
				cell: { aspect_ratio: "21:9", resolution: "1080p" },
				aliases: { resolution: "1080P" },
				state: "unknown",
				reason: "1080p × 21:9: no stated frame",
				question: 11,
			},
		]);
		expect(offersCell(cells, { resolution: "1080P", aspect_ratio: "21:9" })).toBe(false);
		expect(offersCell(cells, { resolution: "1080p", aspect_ratio: "4:3" })).toBe(true);
	});
	test("crossCheck throws on an offered-and-held cell and on a narrowed-away value", () => {
		const verified = verifiedOptions(rows);
		const turbo = covered("h3-max-turbo");
		expect(() => crossCheck(rows, [...verified, turbo])).not.toThrow();
		const both = {
			...turbo,
			cells: {
				...turbo.cells,
				offered: [...(turbo.cells?.offered ?? []), turbo.cells?.held[0].cell],
			},
		} as VerifiedOptions;
		expect(() => crossCheck(rows, [...verified, both])).toThrow("both offers and holds");
		expect(() =>
			crossCheck(rows, [
				...verified,
				{ key: key("seedance-2-fast"), offered: { resolution: { values: ["1080p"] } } } as never,
			]),
		).toThrow();
		expect(() =>
			crossCheck(rows, [
				...verified,
				{ key: key("veo3.1-lite-official"), offered: { resolution: { values: ["4k"] } } } as never,
			]),
		).toThrow();
	});
	test("a rectangular key keeps the per-field form: z-image gives the same items", () => {
		const verified = verifiedOptions(rows);
		const zImage = verified.find((entry) => entry.key.model === "z-image");
		expect(zImage?.cells).toBeUndefined();
		expect(offeredCombinations(verified, key("z-image", "text-to-image"))?.held).toEqual([]);
		const items = (offered: readonly VerifiedOptions[]) =>
			coverage({ rows, offered }).items.filter((item) => item.model === "z-image");
		expect(items(verified)).toEqual(
			items(verified.filter((entry) => entry !== zImage).concat(zImage ?? [])),
		);
	});
	test("a covered key renders one item per held cell", () => {
		const flux = covered("flux-3/text-to-video");
		const items = coverage({ rows, contract: [flux] }).items.filter(
			(item) =>
				item.model === "flux-3/text-to-video" && item.option === "aspect_ratio × resolution",
		);
		expect(items.map(({ values, state, envelope }) => [values, state, !!envelope])).toEqual([
			['"auto" × "720p"', "unknown", false],
			['"auto" × "1080p"', "unknown", false],
			['"21:9" × "1080p"', "pending", true],
			['"2:1" × "1080p"', "pending", true],
			['"16:9" × "1080p"', "pending", true],
			['"9:16" × "1080p"', "pending", true],
		]);
	});
});

describe("the hold resolver reads the cells", () => {
	test("a key whose every cell is undocumented is frame-held, ahead of the output reason", () => {
		const base = row("gemini-omni-1.2-flash");
		const narrowed: DerivedRow = {
			...base,
			options: base.options.map((option) =>
				option.field === "resolution" ? { ...option, domain: { values: ["4k"] } } : option,
			),
			outputPending: { "text-to-video": "no evidence of one output" },
		};
		expect(videoCells(narrowed, "text-to-video").offered).toEqual([]);
		expect(holds(narrowed, "text-to-video")).toEqual({ frame: holdSentences.frame });
		expect(queueRow(narrowed, "text-to-video")).toBe(holdSentences.frame);
		expect(keyReasons(narrowed, "text-to-video")).toEqual([]);
	});
	test("gemini-omni-1.1-flash and 1.2-flash offer cells, so their held 4k cells are no hold", () => {
		for (const model of ["gemini-omni-1.1-flash", "gemini-omni-1.2-flash"]) {
			const cells = videoCells(row(model), "text-to-video");
			expect(cells.offered.length).toBeGreaterThan(0);
			expect(cells.held.map(({ cell }) => cell.resolution)).toEqual(["4k", "4k"]);
			expect(holds(row(model), "text-to-video")).toEqual({});
		}
	});
});

test("H3 Max text offers all 18 fixed settings including the qualified widescreen cell", async () => {
	const { h3Max } = await import("../../src/lib/shared/video-studio/h3-max");
	const derived = videoCells(row("h3-max"), "text-to-video");
	expect(derived.offered).toContainEqual({ resolution: "1080p", aspect_ratio: "21:9" });
	expect(derived.offered).toHaveLength(18);
	expect(derived.held).toHaveLength(0);
	expect(h3Max.cells.held).toHaveLength(0);
	expect([...h3Max.cells.offered].sort()).toEqual([...derived.offered].sort());
	const items = coverage().items.filter(
		(item) => item.model === "h3-max" && item.operation === "text-to-video",
	);
	for (const option of ["prompt", "duration", "resolution", "aspect_ratio"])
		expect(items.find((item) => item.option === option)?.state).toBe("verified");
	expect(items.some((item) => item.option === "aspect_ratio × resolution")).toBe(false);
});

test("Seedance 2 opens both exact cells only for the digest of the candidate built with both", () => {
	const model = row("seedance-2");
	const cells = ["4:3", "3:4"].map((aspect_ratio) => ({ aspect_ratio, resolution: "1080p" }));
	const held = queueRow(model, "text-to-video", { seedanceDigests: [], textFrameIssuers: [] });
	expect(typeof held).toBe("object");
	if (typeof held === "string") throw new Error(held);
	expect(held.contract).toBe("1bd12db6c8fdfa9d02d3d29c365f046baa6d06c69d48b4c9967004ce194ffd40");
	expect(held.cells?.offered.length).toBe(15);
	expect(held.cells?.held.length).toBe(13);

	// Read the candidate digest before supplying qualifying records.
	const candidate = seedanceFrameCandidate(model);
	if (!candidate) throw new Error("Missing candidate digest.");
	expect(candidate).toBe("66a0ba450fd29c0ba459b4060ae9bfb44717d5c567ba1a81eefe1a355fe05c14");
	const opened = queueRow(model, "text-to-video", {
		seedanceDigests: [candidate],
		textFrameIssuers: [],
	});
	expect(typeof opened).toBe("object");
	if (typeof opened === "string") throw new Error(opened);
	expect(opened.contract).toBe(candidate);
	expect(opened.schemas.rest).toBe(
		"ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0",
	);
	expect(opened.cells?.offered.length).toBe(17);
	expect(opened.cells?.held.length).toBe(11);
	for (const cell of cells) {
		expect(offersCell(held.cells, cell)).toBe(false);
		expect(offersCell(opened.cells, cell)).toBe(true);
	}
	const repin = queueRow({ ...model, basis: "a".repeat(64) }, "text-to-video", {
		seedanceDigests: [candidate],
	});
	expect(typeof repin).toBe("object");
	if (typeof repin === "string") throw new Error(repin);
	for (const cell of cells) expect(offersCell(repin.cells, cell)).toBe(false);
	for (const operation of [
		"first-frame-to-video",
		"first-and-last-frame-to-video",
		"reference-to-video",
	] as const)
		expect(queueRow(model, operation, { seedanceDigests: [candidate] })).toEqual(
			queueRow(model, operation),
		);
});

// Captured 2026-12-07. The hashes identify the raw Markdown and HTML in the evidence archive.
// Poyo.ai's Standard Seedance 2 page names 1080p and both ratios in its request guidance.
// https://docs.poyo.ai/api-manual/video-series/seedance-2.md
// SHA-256 58e89ce6154b85d7b7b161cc950ff0c5c4cbc08c75b46859f1499072686890f7
// The Dreamina Seedance 2.0 1080p column is 1664 × 1248 at 4:3 and 1248 × 1664 at 3:4.
// https://docs.byteplus.com/en/docs/ModelArk/1520757
// SHA-256 7e9c93ee89158caf180ab6157c85d42d576418a467887ea349eab2f526719c9e
test("opening two documented Seedance frames removes only their envelope holds", () => {
	const model = row("seedance-2");
	const cells = cellVerdicts(model, "text-to-video").cells.filter(
		({ cell }) => cell.resolution === "1080p",
	);
	for (const [ratio, width, height] of [
		["4:3", 1664, 1248],
		["3:4", 1248, 1664],
	] as const) {
		expect(cells.find(({ cell }) => cell.aspect_ratio === ratio)?.verdict).toMatchObject({
			state: "envelope",
			frame: { width, height },
		});
	}
	const candidate = seedanceFrameCandidate(model);
	if (!candidate) throw new Error("Missing Seedance candidate.");
	const open = queueRow(model, "text-to-video", {
		seedanceDigests: [candidate],
		textFrameIssuers: [],
	});
	const held = queueRow(model, "text-to-video", { seedanceDigests: [], textFrameIssuers: [] });
	if (typeof open === "string" || typeof held === "string")
		throw new Error("Missing Seedance row.");
	const exact = (entry: { key: { provider: string; model: string; operation: string } }) =>
		entry.key.provider === "poyo" &&
		entry.key.model === "seedance-2" &&
		entry.key.operation === "text-to-video";
	const cover = (projected: typeof open) =>
		coverage({
			rows,
			contract: contractOptions(rows).map((entry) =>
				exact(entry) ? { ...entry, cells: projected.cells } : entry,
			),
		});
	const before = cover(held);
	const after = cover(open);
	expect(tally(after.tag)).toEqual(tally(before.tag));
	expect(after.items.filter(({ option }) => !option)).toEqual(
		before.items.filter(({ option }) => !option),
	);
	const pending = (result: typeof before) =>
		result.items
			.filter((item) => exact({ key: item }) && item.envelope)
			.map(({ values }) => values);
	expect(pending(before)).toEqual(['"21:9" × "1080p"', '"4:3" × "1080p"', '"3:4" × "1080p"']);
	expect(pending(after)).toEqual(['"21:9" × "1080p"']);
	expect(after.items.length).toBe(before.items.length - 2);
});

test("a 14-second Seedance re-pin cannot qualify or offer either frame exception", () => {
	const model = row("seedance-2");
	const shorter = {
		...model,
		options: model.options.map((option) =>
			option.field === "duration"
				? { ...option, domain: { ...option.domain, maximum: 14 } }
				: option,
		),
	};
	// This is the 14-second candidate digest the previous deriver calculated with both cells.
	const shorterCandidate = "3c71fb01b58f1c5551601f4f3a7c205d6267ba712eb2cdbe53c3cb33c89b47df";
	expect(seedanceFrameCandidate(shorter)).toBeUndefined();
	const projected = queueRow(shorter, "text-to-video", { seedanceDigests: [shorterCandidate] });
	if (typeof projected === "string") throw new Error(projected);
	expect(projected.save?.seconds).toBe(14);
	expect(projected.cells?.offered.length).toBe(15);
	for (const aspect_ratio of ["4:3", "3:4"])
		expect(offersCell(projected.cells, { aspect_ratio, resolution: "1080p" })).toBe(false);
	expect(offersCell(projected.cells, { aspect_ratio: "1:1", resolution: "1080p" })).toBe(true);
});
