import { describe, expect, test } from "bun:test";
import { offersCell } from "../../src/lib/shared/video-studio/cells";
import { coverage, keyReasons } from "./coverage";
import { crossCheck, type DerivedRow, deriveRows } from "./derive";
import { holdSentences, holds, videoCells } from "./holds";
import { queueRow } from "./queue";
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
		const base = row("veo3.1-fast");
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
	test("veo3.1-fast and gemini-omni-1.2-flash offer cells, so their held 4k cells are no hold", () => {
		for (const model of ["veo3.1-fast", "gemini-omni-1.2-flash"]) {
			const cells = videoCells(row(model), "text-to-video");
			expect(cells.offered.length).toBeGreaterThan(0);
			expect(cells.held.map(({ cell }) => cell.resolution)).toEqual(["4k", "4k"]);
			expect(holds(row(model), "text-to-video")).toEqual({});
		}
	});
});

test("H3 Max text offers the documented widescreen cell and retains both area-tier holds", async () => {
	const { h3Max } = await import("../../src/lib/shared/video-studio/h3-max");
	const derived = videoCells(row("h3-max"), "text-to-video");
	expect(derived.offered).toContainEqual({ resolution: "1080p", aspect_ratio: "21:9" });
	expect([...h3Max.cells.held]).toEqual([...derived.held]);
	expect([...h3Max.cells.offered].sort()).toEqual([...derived.offered].sort());
	const items = coverage().items.filter(
		(item) => item.model === "h3-max" && item.operation === "text-to-video",
	);
	for (const option of ["prompt", "duration", "resolution", "aspect_ratio"])
		expect(items.find((item) => item.option === option)?.state).toBe("verified");
	expect(
		items
			.filter((item) => item.option === "aspect_ratio × resolution")
			.map(({ values, state }) => [values, state]),
	).toEqual([
		['"4:3" × "1080p"', "unknown"],
		['"3:4" × "1080p"', "unknown"],
	]);
});
