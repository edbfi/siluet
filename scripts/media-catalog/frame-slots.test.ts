// G8 T2: each frame row's slots come from reviewed role notes, and a frame operation is refused
// for a missing role, an unqualified `frames` class or an empty cell that is not offered.
import { describe, expect, test } from "bun:test";
import ledger from "../../docs/media-catalog.v1.json";
import { videoQualifiedClasses } from "../../src/lib/shared/media-catalog/eligibility";
import { frameRoleNotes } from "../../src/lib/shared/media-catalog/frame-role-notes";
import {
	type FrameRoleNote,
	isFrameOperation,
} from "../../src/lib/shared/media-catalog/frame-roles";
import { frameInput } from "../../src/lib/shared/video-studio/poyo-frames";
import {
	type CatalogEntry,
	type DerivedRow,
	deriveRow,
	deriveRows,
	type LedgerRow,
	pinned,
	staleBindings,
} from "./derive";
import { cellVerdicts, frameCells, holdSentences } from "./holds";
import { queueRow } from "./queue";
import { frameRefusal } from "./queue-build";
import catalogSource from "./sources/poyo-695a325.json";

const rows = deriveRows();
const row = (model: string) => {
	const found = rows.find((candidate) => candidate.model === model);
	if (!found) throw new Error(model);
	return found;
};
const ff = "first-frame-to-video" as const;
const flf = "first-and-last-frame-to-video" as const;
type Slot = [wire: string, index: number | null, role: "start" | "end"];
const urls = (_start: string, end?: string) =>
	[["image_urls", 0, "start"], ...(end ? [["image_urls", 1, "end"]] : [])] as Slot[];
const scalars = (both: boolean) =>
	[["start_image_url", null, "start"], ...(both ? [["end_image_url", null, "end"]] : [])] as Slot[];
const pair = { [ff]: urls("s"), [flf]: urls("s", "e") };

/** Every frame row's slots by operation, or null where a role is not quoted. */
const expected: Record<string, Record<string, Slot[] | null>> = {
	"flux-3-max/image-to-video": pair,
	"flux-3.1/image-to-video": { [ff]: urls("s") },
	"flux-3/first-last-frame-to-video": { [flf]: urls("s", "e") },
	"flux-3/image-to-video": { [ff]: urls("s") },
	"gemini-omni-1.1-flash": pair,
	"gemini-omni-1.2-flash": pair,
	"grok-imagine": { [ff]: null },
	"grok-imagine-video-1.5": { [ff]: urls("s") },
	"h3-max": pair,
	"h3-max-turbo": pair,
	"hailuo-02": { [ff]: null, [flf]: null },
	"hailuo-02-pro": { [ff]: null, [flf]: null },
	"hailuo-03": pair,
	"hailuo-2.3": { [ff]: scalars(false) },
	"happy-horse": { [ff]: urls("s") },
	"happy-horse-1.1": { [ff]: urls("s") },
	"kling-1.6/pro": { [ff]: scalars(false), [flf]: scalars(true) },
	"kling-1.6/standard": { [ff]: scalars(false) },
	"kling-2.1/pro": { [ff]: scalars(false), [flf]: scalars(true) },
	"kling-2.1/standard": { [ff]: scalars(false) },
	"kling-2.5-turbo-pro": { [ff]: scalars(false), [flf]: scalars(true) },
	happywan: pair,
	"happywan-prime": pair,
	"kling-2.6": { [ff]: null, [flf]: null },
	"kling-3.0-turbo/pro": { [ff]: urls("s") },
	"kling-3.0-turbo/standard": { [ff]: urls("s") },
	"kling-3.0/4K": pair,
	"kling-3.0/pro": pair,
	"kling-3.0/standard": pair,
	"kling-4.0": pair,
	"kling-4.5-preview": pair,
	"kling-4.0-flash": { [ff]: urls("s") },
	"kling-o3/4K": pair,
	"kling-o3/pro": pair,
	"kling-o3/standard": pair,
	"ltx-2.5-fast": pair,
	"ltx-2.5-pro": pair,
	"magi-2": { [ff]: null, [flf]: null },
	"omni-flash": { [ff]: null },
	"muse-video-2": { [ff]: urls("s") },
	"pixverse-v6-max": { [ff]: urls("s") },
	"pixverse-v7": { [ff]: urls("s") },
	"runway-gen-4.5": { [ff]: null },
	"seedance-1.0-pro": { [ff]: null },
	// Retired at 31c3c39: its role notes went with its catalog entry.
	"seedance-1.5-pro": { [ff]: null, [flf]: null },
	"seedance-2": pair,
	"seedance-2-fast": pair,
	"seedance-2-mini": pair,
	"seedance-2.5": pair,
	"seedance-2.5-flash": pair,
	"seedance-2.6": pair,
	"seedance-2.6-flash": pair,
	// Retired on 2026-12-10, and gone from the catalog at c7d4ccd: their role notes went with it.
	"veo3.1-fast": { [ff]: null, [flf]: null },
	"veo3.1-fast-official": { [ff]: null, [flf]: urls("s", "e") },
	"veo3.1-lite-official": { [ff]: null, [flf]: urls("s", "e") },
	"veo3.1-quality": { [ff]: null, [flf]: null },
	"veo3.1-quality-official": { [ff]: null, [flf]: urls("s", "e") },
	"vidu-q4": { [ff]: urls("s") },
	"wan2.2-image-to-video-fast": { [ff]: null },
	"wan2.5-image-to-video": { [ff]: null },
	"wan2.6-image-to-video": { [ff]: null },
	"wan2.7-image-to-video": pair,
	"wan3.0-image-to-video": pair,
	"wan3.0-prime-image-to-video": pair,
};

const frameRows = rows.filter((candidate) => candidate.operations.some(isFrameOperation));

describe("frame slots come from reviewed role notes", () => {
	test("each of the 64 frame rows' slots, in role order", () => {
		expect(frameRows).toHaveLength(64);
		expect(frameRows.map(({ model }) => model)).toEqual(Object.keys(expected).sort());
		for (const candidate of frameRows) {
			const operations: string[] = candidate.operations.filter(isFrameOperation);
			expect([candidate.model, operations]).toEqual([
				candidate.model,
				Object.keys(expected[candidate.model]).filter((operation) =>
					operations.includes(operation),
				),
			]);
			for (const operation of operations) {
				const slots = candidate.frames?.[operation];
				expect([
					candidate.model,
					operation,
					slots?.map(({ wire, index, role }) => [wire, index ?? null, role]) ?? null,
				]).toEqual([candidate.model, operation, expected[candidate.model][operation]]);
			}
		}
	});

	const ledgerRow = (model: string) =>
		ledger.providers.poyo.rows.find((candidate) => candidate.ids.includes(model)) as LedgerRow;
	const entryOf = (model: string) =>
		catalogSource.entries.find(
			(candidate) => candidate.model_id === model,
		) as unknown as CatalogEntry;
	const derive = (model: string, notes: readonly FrameRoleNote[]) =>
		deriveRow(ledgerRow(model), model, entryOf(model), { ...pinned, frameRoleNotes: notes });

	test("each role note passes, fails on a changed quote and is stale on a changed hash", () => {
		expect(frameRoleNotes).toHaveLength(84);
		for (const note of frameRoleNotes) {
			const swap = (next: FrameRoleNote) =>
				derive(
					note.model,
					frameRoleNotes.map((entry) => (entry === note ? next : entry)),
				);
			expect(swap(note).frames?.[note.operation]?.length ?? 0).toBeGreaterThanOrEqual(0);
			const changed = {
				...note,
				slots: note.slots.map((slot, index) =>
					index === 0 ? { ...slot, quote: `${slot.quote} (changed)` } : slot,
				),
			};
			expect(() => swap(changed)).toThrow("role note");
			const stale = { ...note, schemaSha256: "0".repeat(64) };
			// A note on another hash binds no row, so it neither types a slot nor passes the stale check.
			expect(swap(stale).frames?.[note.operation]).toBeUndefined();
			expect(
				staleBindings(
					rows,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					[stale],
					[],
					[],
				),
			).toEqual([`${note.model} ${note.operation} (frame role note)`]);
		}
		expect(staleBindings(rows)).toEqual([]);
	});

	test.each([
		["pixverse-v6-max", ff],
		["seedance-2.5", ff],
		["seedance-2.5", flf],
	] as const)("%s %s rejects a changed role page digest", (model, operation) => {
		const note = frameRoleNotes.find(
			(entry) => entry.model === model && entry.operation === operation,
		);
		if (!note?.page) throw new Error("Missing page-bound role note.");
		const moved = { ...note, page: { ...note.page, sha256: "1".repeat(64) } };
		expect(() => derive(model, [moved])).toThrow("pinned review lacks");
		expect(
			staleBindings(
				rows,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				[moved],
				[],
				[],
			),
		).toEqual([`${model} ${operation} (frame role note)`]);
	});

	test("scalar kling-2.1/pro first-and-last frame sends start_image_url and end_image_url", () => {
		const slots = row("kling-2.1/pro").frames?.[flf] ?? [];
		expect(
			frameInput(slots, ["https://media.example/a.png", "https://media.example/b.png"]),
		).toEqual({
			start_image_url: "https://media.example/a.png",
			end_image_url: "https://media.example/b.png",
		});
		const h3 = row("h3-max").frames?.[flf] ?? [];
		expect(frameInput(h3, ["https://media.example/a.png", "https://media.example/b.png"])).toEqual({
			image_urls: ["https://media.example/a.png", "https://media.example/b.png"],
		});
	});
});

/** A copy of a row with one output stubbed in on its frame operations, as T4 derives it. */
const withOutput = (model: string): DerivedRow => {
	const found = row(model);
	const counts = Object.fromEntries(
		found.operations.filter(isFrameOperation).map((operation) => [operation, null]),
	);
	return { ...found, counts: { ...found.counts, ...counts }, outputPending: undefined };
};

describe("queueRow refuses a frame operation before its references", () => {
	// From T4 a frame key with no offered cell takes the frame hold first, so the role, class and
	// empty-cell refusals are read where queueRow reads them, after its holds.
	test("hailuo-02's image_urls names no start role: role not quoted", () => {
		for (const operation of [ff, flf]) {
			expect(frameRefusal(withOutput("hailuo-02"), operation, videoQualifiedClasses())).toBe(
				"role not quoted",
			);
			expect(queueRow(withOutput("hailuo-02"), operation)).toBe(holdSentences.frame);
		}
		// VEO 3.1 Official names a starting frame only beside an ending frame (T4's picker sentence).
		expect(frameRefusal(withOutput("veo3.1-fast-official"), ff, videoQualifiedClasses())).toBe(
			"role not quoted: one image",
		);
	});

	const noField = [
		["kling-2.1/pro", ff],
		["kling-2.1/pro", flf],
		["kling-2.1/standard", ff],
		["kling-2.5-turbo-pro", ff],
		["kling-2.5-turbo-pro", flf],
		["kling-3.0/4K", ff],
		["kling-3.0/4K", flf],
	] as const;

	test("the 7 keys with no frame field have one empty cell, unknown with question 11", () => {
		for (const [model, operation] of noField) {
			expect(frameCells(row(model), operation).fields).toEqual([]);
			const { cells } = cellVerdicts(row(model), operation);
			expect(cells).toHaveLength(1);
			expect(cells[0].verdict).toMatchObject({ state: "unknown", question: 11 });
		}
	});

	test("each is refused for the frames class, then for its empty cell, and held in queueRow", () => {
		for (const [model, operation] of noField) {
			const stubbed = withOutput(model);
			expect(frameRefusal(stubbed, operation, videoQualifiedClasses([]))).toBe(
				"class not yet qualified: frames",
			);
			expect(frameRefusal(stubbed, operation, videoQualifiedClasses())).toBe("no offered cell");
			expect(queueRow(stubbed, operation)).toBe(holdSentences.frame);
		}
	});

	test("text-to-video is unchanged: its rows still build", () => {
		expect(typeof queueRow(row("wan3.0-text-to-video"), "text-to-video")).toBe("object");
	});
});
