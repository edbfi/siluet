import { describe, expect, test } from "bun:test";
import ledger from "../../docs/media-catalog.v1.json";
import {
	type ReviewedOverride,
	reviewedOverrides,
} from "../../src/lib/server/providers/poyo/catalog/overrides";
import { qualifierDispositions } from "../../src/lib/server/providers/poyo/catalog/qualifiers";
import { reviewedRules } from "../../src/lib/server/providers/poyo/catalog/rules";
import { videoDispositions } from "../../src/lib/server/providers/poyo/catalog/video/dispositions";
import type { OverridePage } from "../../src/lib/server/providers/poyo/catalog/video/exclusions";
import { coverage, keyReasons } from "./coverage";
import {
	type CatalogEntry,
	type DerivedRow,
	deriveRow,
	deriveRows,
	type LedgerRow,
	narrowedDomain,
	pinned,
	qualifierProblems,
	type RowSources,
	staleBindings,
} from "./derive";
import {
	countingBlockers,
	frameCells,
	holdSentences,
	holds,
	measuredSave,
	saveSeconds,
} from "./holds";
import { reviewOnlyReason } from "./picker";
import { queueRow } from "./queue";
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
const noOutput = "no evidence of one output";
/** A copy of a real row whose text-to-video already carries the output reason (T5 adds it). */
const withOutput = (model: string, operation = "text-to-video"): DerivedRow => ({
	...row(model),
	outputPending: { ...row(model).outputPending, [operation]: noOutput },
});
const keyItems = (rows: DerivedRow[], model: string, operation = "text-to-video") =>
	coverage({ rows, offered: [], contract: [] }).items.filter(
		(item) => item.model === model && item.operation === operation,
	);

describe("construct-less rules keep their field's typed kind and supply its domain", () => {
	test("Veo Official durations are 4, 6, 8 on text only, projected as an enum", () => {
		const duration = option("veo3.1-fast-official", "duration");
		expect(duration.kind).toBe("integer");
		expect(narrowedDomain(row("veo3.1-fast-official"), duration, "text-to-video").values).toEqual([
			4, 6, 8,
		]);
		expect(
			narrowedDomain(row("veo3.1-fast-official"), duration, "first-frame-to-video").values,
		).toBeUndefined();
		expect(option("wan2.7-text-to-video", "duration").kind).toBe("integer");
		expect(
			narrowedDomain(
				row("wan2.7-text-to-video"),
				option("wan2.7-text-to-video", "duration"),
				"text-to-video",
			).values,
		).toEqual([5, 10, 15]);
		expect(option("happy-horse", "prompt").kind).toBe("free-text");
		for (const model of ["seedance-2", "seedance-2-fast"])
			expect(narrowedDomain(row(model), option(model, "duration"), "text-to-video")).toMatchObject({
				minimum: 4,
				maximum: 15,
			});
		// A listed domain is bounded: no "no documented maximum" item.
		expect(
			keyItems(rows, "veo3.1-fast-official").filter(
				(item) => item.option === "duration" && item.reason === "no documented maximum",
			),
		).toEqual([]);
	});
});

describe("narrowings", () => {
	test("seedance-2-fast keeps Poyo's resolution narrowing; seedance-2 keeps four tiers", () => {
		for (const operation of row("seedance-2-fast").operations)
			expect(
				narrowedDomain(row("seedance-2-fast"), option("seedance-2-fast", "resolution"), operation)
					.values,
			).toEqual(["480p", "720p"]);
		expect(
			narrowedDomain(row("seedance-2"), option("seedance-2", "resolution"), "text-to-video").values,
		).toEqual(["480p", "720p", "1080p", "4k"]);
	});
	test("Veo 3.1 offers only 8 s on every operation, and veo3.1-lite-official loses 4k", () => {
		// The page's 8 seconds binds each mode, as the seedance-2-fast and Lite Official overrides do.
		// veo3.1-lite offers text alone; Fast and Quality left with their catalog entries (c7d4ccd).
		for (const model of ["veo3.1-lite"])
			for (const operation of row(model).operations)
				expect([
					model,
					operation,
					narrowedDomain(row(model), option(model, "duration"), operation).values,
				]).toEqual([model, operation, [8]]);
		expect(
			narrowedDomain(
				row("veo3.1-lite-official"),
				option("veo3.1-lite-official", "resolution"),
				"text-to-video",
			).values,
		).toEqual(["720p", "1080p"]);
	});
	test("kling_elements leaves the eight text keys only", () => {
		const items = coverage().items.filter((item) => item.option === "kling_elements");
		for (const model of [
			"kling-3.0/4K",
			"kling-3.0/pro",
			"kling-3.0/standard",
			"kling-4.0",
			"kling-4.0-flash",
			"kling-o3/4K",
			"kling-o3/pro",
			"kling-o3/standard",
		]) {
			expect(
				items.filter((item) => item.model === model && item.operation === "text-to-video"),
			).toEqual([]);
			expect(items.some((item) => item.model === model)).toBe(true);
		}
	});
});

describe("pending is per operation", () => {
	test("x-server-validation stays pending on every operation but text-to-video, the frame modes and reference mode", () => {
		for (const model of [
			"ltx-2.5-fast",
			"ltx-2.5-pro",
			"gemini-omni-1.2-flash",
			"kling-4.0-flash",
		]) {
			const derived = row(model);
			expect(derived.pending).toEqual([]);
			expect(derived.operationPending?.["text-to-video"]).toBeUndefined();
			// G8 reads the construct for the frame modes too, and G8b for reference mode.
			const read = [
				"text-to-video",
				"first-frame-to-video",
				"first-and-last-frame-to-video",
				"reference-to-video",
			];
			for (const operation of derived.operations.filter((op) => !read.includes(op)))
				expect(derived.operationPending?.[operation]).toEqual(["schema uses x-server-validation"]);
			for (const operation of derived.operations.filter((op) => read.includes(op)))
				expect(derived.operationPending?.[operation]).toBeUndefined();
		}
		expect(row("kling-4.0").operationPending?.["video-edit"]?.[0]).toMatch(
			/^schema uses oneOf in allOf/,
		);
	});
	test("queueRow refuses an operation with its own pending reason, and still queues another", () => {
		const image = rows.find(
			(candidate) =>
				candidate.media === "image" &&
				candidate.operations.includes("reference-image-edit") &&
				typeof queueRow(candidate, "reference-image-edit") !== "string" &&
				typeof queueRow(candidate, "text-to-image") !== "string",
		) as DerivedRow;
		const injected = {
			...image,
			operationPending: { "reference-image-edit": ["schema uses x-test"] },
		};
		expect(queueRow(injected, "reference-image-edit")).toBe("schema uses x-test");
		expect(typeof queueRow(injected, "text-to-image")).toBe("object");
	});
	test("keyReasons and the picker read the operation's own reason", () => {
		expect(keyReasons(row("ltx-2.5-fast"), "driving-audio-to-video")).toEqual([
			"schema uses x-server-validation",
		]);
		expect(keyReasons(row("ltx-2.5-fast"), "first-frame-to-video")).toEqual([]);
		expect(
			reviewOnlyReason(
				row("ltx-2.5-fast"),
				[],
				["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"],
			),
		).toBe("Poyo.ai's input schema uses forms Siluet does not read yet");
	});
});

describe("holds", () => {
	test("a frame hold is a key-level hold: held 4k cells on an offering key are no hold", () => {
		// veo3.1-lite holds its 4k cells and offers 720p and 1080p.
		expect(holds(row("veo3.1-lite"), "text-to-video")).toEqual({});
		expect(holds(row("gemini-omni-1.2-flash"), "text-to-video")).toEqual({});
		expect(holds(row("h3-max-turbo"), "text-to-video")).toEqual({});
		expect(holds(row("hailuo-03"), "text-to-video")).toEqual({ frame: holdSentences.frame });
		// No duration field and no documented length: its reviewed measured limit lifts the Save hold.
		expect(holds(row("wan2.2-text-to-video-fast"), "text-to-video")).toEqual({});
		expect(saveSeconds(row("wan2.2-text-to-video-fast"), "text-to-video")).toBeNull();
		expect(measuredSave(row("wan2.2-text-to-video-fast"), "text-to-video")?.seconds).toBe(5);
		expect(frameCells(row("h3-max-turbo"), "text-to-video").cells).toHaveLength(3 * 6);
	});
	test("holds apply to text-to-video and, from G8, the frame operations only", () => {
		for (const model of ["runway-gen-4.5"]) {
			// G8: their first frame has no frame record, so the frame hold takes it.
			expect(holds(row(model), "first-frame-to-video")).toEqual({ frame: holdSentences.frame });
			const injected = withOutput(model, "first-frame-to-video");
			const [key] = keyItems(
				[injected, ...rows.filter((r) => r.model !== model)],
				model,
				"first-frame-to-video",
			).filter((item) => !item.option);
			// A held key never reads its output reason.
			expect(key).toMatchObject({ state: "unknown", question: 11 });
			expect(keyReasons(injected, "first-frame-to-video")).toEqual([]);
		}
	});
	test("only options without a gap are checked for class", () => {
		expect(countingBlockers(row("kling-2.5-turbo-pro"), "text-to-video")).toEqual([]);
		expect(countingBlockers(row("wan2.5-text-to-video"), "text-to-video")).toEqual([]);
		const base = withOutput("hailuo-03");
		const number = {
			field: "cfg_scale",
			kind: "number" as const,
			domain: { minimum: 0, maximum: 1 },
			default: { state: "unresolved" as const, reason: "missing" },
		};
		const gapped = {
			...base,
			options: [
				...base.options,
				{ ...number, gap: { state: "unknown" as const, reason: "x", question: 11 } },
			],
		};
		const clear = { ...base, options: [...base.options, number] };
		const others = rows.filter((r) => r.model !== "hailuo-03");
		const state = (candidate: DerivedRow) =>
			keyItems([candidate, ...others], "hailuo-03").find((item) => !item.option);
		expect(state(gapped)).toMatchObject({ state: "unknown", question: 11 });
		expect(state(clear)).toMatchObject({ state: "pending", reason: "G7" });
	});
	test("a held key never reads the output reason, ahead of which the hold comes everywhere", () => {
		// wan2.2-text-to-video-fast's measured Save limit (2026-12-10) leaves it unheld.
		for (const model of ["hailuo-03", "hailuo-2.3", "kling-1.6/pro", "kling-1.6/standard"]) {
			const injected = withOutput(model);
			const others = rows.filter((r) => r.model !== model);
			const items = keyItems([injected, ...others], model);
			expect(items.some((item) => item.reason.includes(noOutput))).toBe(false);
			const hold = holds(injected, "text-to-video");
			const sentence = hold.frame ?? hold.save;
			expect(queueRow(injected, "text-to-video")).toBe(sentence as string);
			expect(reviewOnlyReason(injected)).toBe(sentence as string);
		}
		// kling-1.6 sends cfg_scale (number), a class G7 never qualifies: R with "G7".
		const kling = keyItems(
			[withOutput("kling-1.6/pro"), ...rows.filter((r) => r.model !== "kling-1.6/pro")],
			"kling-1.6/pro",
		);
		expect(kling.find((item) => !item.option)).toMatchObject({ state: "pending", reason: "G7" });
		// A frame-held W key: key and frame items unknown with question 11, other items "G7".
		const hailuo = keyItems(rows, "hailuo-03");
		expect(hailuo.find((item) => !item.option)).toMatchObject({ state: "unknown", question: 11 });
		expect(hailuo.find((item) => item.option === "aspect_ratio")).toMatchObject({
			state: "unknown",
			question: 11,
		});
		expect(hailuo.find((item) => item.option === "duration")).toMatchObject({
			state: "pending",
			reason: "G7",
		});
	});
	test("an offering key without a hold still reads the output reason", () => {
		for (const model of ["veo3.1-lite", "gemini-omni-1.2-flash"])
			expect(keyReasons(withOutput(model), "text-to-video")).toEqual([noOutput]);
	});
});

describe("qualifiers on shared schemas", () => {
	test('the reviewed dispositions leave no problem and no later(…, "G7") or later(…, "G8")', () => {
		expect(qualifierProblems()).toEqual([]);
		expect(
			qualifierDispositions.filter(
				(entry) => entry.applies.to === "slice" && ["G7", "G8"].includes(entry.applies.slice),
			),
		).toEqual([]);
	});
	test("a disposition waiting for G8 is a problem, since G8 has landed", () => {
		const [first] = qualifierDispositions;
		const waiting = { ...first, applies: { to: "slice" as const, slice: "G8", reason: "x" } };
		expect(
			qualifierProblems({
				dispositions: qualifierDispositions.map((entry) => (entry === first ? waiting : entry)),
			}).some((problem) => problem.endsWith("waits for G8, which has landed: resolve it")),
		).toBe(true);
	});
	const veo = qualifierDispositions.filter(
		(entry) => entry.path === "properties/duration" && entry.quote === "supports 8 seconds only",
	);
	const ruled = veo.find((entry) => entry.applies.to === "ruled");
	const others = qualifierDispositions.filter((entry) => !veo.includes(entry));
	const check = (changed: typeof veo, rules = reviewedRules) =>
		qualifierProblems({ dispositions: [...others, ...changed], rules });
	test("a ruled disposition passes only with its rule on each source, models and reason", () => {
		if (ruled?.applies.to !== "ruled") throw new Error("no ruled disposition");
		const { applies } = ruled;
		const swap = (next: typeof applies) =>
			veo.map((entry) => (entry === ruled ? { ...ruled, applies: next } : entry));
		expect(check(veo)).toEqual([]);
		expect(check(swap({ ...applies, rules: { catalog: applies.rules.catalog } }))).not.toEqual([]);
		expect(check(swap({ ...applies, models: ["veo3.1-fast-official"] }))).not.toEqual([]);
		expect(check(swap({ ...applies, reason: "" }))).not.toEqual([]);
		expect(
			check(
				veo,
				reviewedRules.map((rule) =>
					rule.id === applies.rules.rest ? { ...rule, schemaSha256: "0".repeat(64) } : rule,
				),
			),
		).not.toEqual([]);
		const frames = veo.find(
			(entry) => entry.applies.to === "slice" && entry.applies.slice === "question 11",
		);
		expect(frames).toBeDefined();
		expect(
			check(
				veo.map((entry) =>
					entry === frames ? { ...frames, operations: ["first-and-last-frame-to-video"] } : entry,
				),
			),
		).not.toEqual([]);
	});
});

describe("each G7 narrowing has a negative fixture", () => {
	const ledgerRow = (model: string) =>
		ledger.providers.poyo.rows.find((candidate) => candidate.ids.includes(model)) as LedgerRow;
	const entryOf = (model: string) =>
		catalogSource.entries.find(
			(candidate) => candidate.model_id === model,
		) as unknown as CatalogEntry;
	const derive = (model: string, changes: Partial<RowSources>) =>
		deriveRow(ledgerRow(model), model, entryOf(model), { ...pinned, ...changes });
	test("a kling_elements exclusion is stale on a changed quote, a wrong quoteAt or a changed hash", () => {
		const exclusions = pinned.fieldExclusions ?? [];
		const elements = exclusions.filter(
			(entry) => entry.field === "kling_elements" && entry.operation === "text-to-video",
		);
		expect(elements).toHaveLength(11);
		for (const target of elements) {
			const swap = (next: typeof target) =>
				derive(target.model, {
					fieldExclusions: exclusions.map((entry) => (entry === target ? next : entry)),
				});
			expect(() => swap(target)).not.toThrow();
			expect(() => swap({ ...target, quote: `${target.quote} (changed)` })).toThrow();
			expect(() => swap({ ...target, quoteAt: "prompt" })).toThrow();
			// A changed hash binds no row, so derivation reports it stale.
			expect(staleBindings(rows, [{ ...target, schemaSha256: "0".repeat(64) }], [], [])).toEqual([
				`${target.model} kling_elements`,
			]);
		}
	});
	test("the page-sourced Lite Official override fails on a changed page or a missing quote", () => {
		const page = "https://docs.poyo.ai/api-manual/video-series/veo-3-1-official.md";
		const pages = pinned.pages ?? {};
		const recorded = pages[page];
		expect(() => derive("veo3.1-lite-official", {})).not.toThrow();
		expect(() =>
			derive("veo3.1-lite-official", {
				pages: { ...pages, [page]: { ...recorded, sha256: "0".repeat(64) } },
			}),
		).toThrow("quotes page text its pinned review lacks");
		expect(() =>
			derive("veo3.1-lite-official", {
				pages: { ...pages, [page]: { ...recorded, overrides: {} } },
			}),
		).toThrow("quotes page text its pinned review lacks");
	});
	test("a page-sourced override at another page digest, or a disposition binding no row, is stale", () => {
		expect(staleBindings(rows)).toEqual([]);
		const lite = reviewedOverrides.find((override) => override.page) as ReviewedOverride;
		const page = { ...(lite.page as OverridePage), sha256: "0".repeat(64) };
		expect(staleBindings(rows, [{ ...lite, page }], [], [], [])).toEqual([
			`${lite.model} ${lite.field} (page ${page.url})`,
		]);
		const [disposition] = videoDispositions;
		expect(staleBindings(rows, [], [], [], [disposition])).toEqual([]);
		expect(
			staleBindings(rows, [], [], [], [{ ...disposition, schemaSha256: "0".repeat(64) }]),
		).toEqual([`${disposition.id} (disposition)`]);
		// Each named model must carry the digest, not only one of them.
		expect(
			staleBindings(
				rows,
				[],
				[],
				[],
				[{ ...disposition, models: [...disposition.models, "veo3.1-lite"] }],
			),
		).toEqual([`${disposition.id} (disposition)`]);
	});
	test("a video rule is stale on a changed quote", () => {
		const rules = pinned.rules.map((rule) =>
			rule.id === "seedance-2-duration-catalog"
				? { ...rule, quote: "integers from 4 to 16" }
				: rule,
		);
		expect(() => derive("seedance-2", { rules })).toThrow();
	});
});

test("an orphaned held tier is a stale binding", () => {
	// Nano Banana 3's held 8K binds its catalog schema; a re-pinned schema leaves it orphaned.
	const orphaned = rows.map((row) =>
		row.model === "nano-banana-3" ? { ...row, catalog: "0".repeat(64) } : row,
	);
	expect(staleBindings(rows)).toEqual([]);
	expect(staleBindings(orphaned)).toContain("nano-banana-3 resolution");
});
