import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { wanPrimeTextKey, wanTextKey } from "../../../shared/media-catalog/toapis-video-rows";
import { fitsLabelFrame } from "../../../shared/video-studio/frame-limits";
import { labelFrame } from "../../../shared/video-studio/frames";
import {
	containerNoteBlocker,
	containerNoteProblem,
	containerNotes,
	containerRecordDigest,
	containerRecords,
} from "./container-notes";
import { toapisVideoQueueRowFor } from "./video-rows";
import inventory from "./video-rows-inventory.json";
import { videoStatusGuide } from "./video-status-guide";
import standard from "./wan3.0-video.check.json";
import prime from "./wan3.0-video-prime.check.json";

const row = (key: typeof wanTextKey | typeof wanPrimeTextKey) => {
	const found = toapisVideoQueueRowFor(key);
	if (!found) throw new Error(`Missing ${key.model}.`);
	return found;
};
const wanPage = inventory.text.find((entry) => entry.model === "wan3.0-video")?.sha256;
// The digests both paid checks ran under, before ToAPIs' 2026-12-09 host-only change.
const ranUnder = {
	page: "2d06c45f733cb58876f8f9f93e11121fa4a53a41b5541e65a22ec416d6f015a0",
	statusGuide: "db6d92181116c2626d5ac868a8d847715c66c1dcefcf82af6121f6cfac3077f7",
};

describe("each Wan 3.0 paid check record (G11a Wan 3.0 amendment, *Record*)", () => {
	test.each([
		[standard, "wan3.0-video", "13.16", "0.0658", 1_189_463],
		[prime, "wan3.0-video-prime", "20.56", "0.1028", 1_269_757],
	] as const)(
		"%#: %s records its check, settled MP4 and both digests",
		(record, model, credits, usd, bytes) => {
			expect(record.model).toBe(model);
			expect(record.date).toBe("2026-12-08");
			// The check ran under the 2026-12-08 pins; the notes carry them past the host-only re-pin.
			expect(record.page.sha256).toBe(ranUnder.page);
			expect(record.statusGuide.sha256).toBe(ranUnder.statusGuide);
			// The cheapest text request Queue would send for that cell, from the composer's start values.
			expect(record.request.body).toEqual({
				model,
				prompt: "A paper boat drifts across a still pond at dawn.",
				duration: 2,
				ratio: "16:9",
				resolution: "480p",
				audio: true,
				watermark: false,
				prompt_extend: true,
				disable_nsfw: false,
			});
			expect(record.acknowledgement).toMatchObject({
				status: 200,
				body: { object: "video", model, status: "queued", id: "tsk_vid_REDACTED" },
			});
			// Every read is generation.task with the same ID and model; usage stays apart from billing.
			for (const read of record.reads)
				expect(read.body).toMatchObject({
					id: "tsk_vid_REDACTED",
					model,
					object: "generation.task",
				});
			const last = record.reads.at(-1);
			expect(last?.body).toMatchObject({ status: "completed", result: { type: "video" } });
			expect(last?.body).not.toHaveProperty("usage");
			expect(last?.body).not.toHaveProperty("billing");
			expect(last?.usage).toEqual({ charge_type: "per_second", output_seconds: 2 });
			expect(last?.billing).toEqual({ status: "settled", credits, cost_usd: usd });
			expect(last?.body.result?.data).toEqual([{ url: "https://REDACTED", format: "mp4" }]);
			expect(record.file).toMatchObject({
				bytes,
				brand: "isom",
				frame: { width: 854, height: 480 },
				duration: 2.02,
				tracks: [
					{ type: "video", samples: 60 },
					{ type: "audio", samples: 88 },
				],
			});
			expect(record.download).toMatchObject({ status: 200, bytes, sha256: record.file.sha256 });
			expect(record.outcome).toBe("mp4");
		},
	);

	test("the records hold no task IDs, links, keys or account identifiers", () => {
		for (const file of ["wan3.0-video.check.json", "wan3.0-video-prime.check.json"]) {
			const text = readFileSync(new URL(file, import.meta.url), "utf8");
			const urls = [...text.matchAll(/https?:\/\/[^"\s]*/g)].map(([url]) => url);
			expect(new Set(urls)).toEqual(
				new Set([
					"https://docs.toapis.com/docs/en/api-reference/videos/wan3.0/generation.md",
					"https://docs.toapis.com/docs/en/api-reference/tasks/video-status.md",
					"https://toapis.com/v1/videos/generations",
					"https://REDACTED",
					"https://REDACTED.",
				]),
			);
			expect([...text.matchAll(/tsk_[A-Za-z0-9_]+/g)].map(([id]) => id)).toEqual(
				expect.arrayContaining(["tsk_vid_REDACTED"]),
			);
			expect(text).not.toMatch(/tsk_(?!vid_REDACTED)/);
			expect(text).not.toMatch(
				/\b(sk-|Bearer|api_key|account|user_id|request_id|client_business_id)/i,
			);
		}
	});

	test("each ID's 480p frame exceeds the 853 × 480 label reading, so 1080p at 16:9 and 9:16 are held", () => {
		expect(labelFrame("480p", "16:9")).toEqual({ width: 853, height: 480 });
		for (const key of [wanTextKey, wanPrimeTextKey]) {
			const record = containerRecords.find((entry) => entry.model === key.model);
			expect(record?.file.frame.width).toBeGreaterThan(853);
			const { cells } = row(key);
			expect(cells?.held.map(({ cell }) => cell)).toEqual([
				{ resolution: "1080p", ratio: "21:9" },
				{ resolution: "1080p", ratio: "16:9" },
				{ resolution: "1080p", ratio: "9:16" },
			]);
			expect(cells?.held.every((held) => held.state === "pending" && held.envelope)).toBe(true);
			expect(cells?.offered).toHaveLength(15);
			// Every offered cell fits D6 by its label; the largest is 1080p 4:3.
			for (const cell of cells?.offered ?? []) {
				const frame = labelFrame(String(cell.resolution), String(cell.ratio));
				expect(frame && fitsLabelFrame(frame)).toBe(true);
			}
			expect(row(key).fields.find(({ wire }) => wire === "ratio")?.preselect).toBe("4:3");
		}
	});
});

// The 2026-12-09 checks under rule 3 that settled MP4, each with its page's submit object, its
// settled credits and its measured frame, which is evidence for its own cell alone.
const settled = [
	["grok-video-1.5", "generation.task", "2.04", { width: 848, height: 480 }],
	["MiniMax-H3", "generation.task", "32", { width: 1344, height: 768 }],
	["MiniMax-H3-Highspeed", "generation.task", "16", { width: 864, height: 480 }],
	["MiniMax-H3-Lite", "generation.task", "10", { width: 864, height: 480 }],
	["MiniMax-H3-Max", "generation.task", "40", { width: 832, height: 480 }],
	["happyhorse-1.1", "video", "38.5712", { width: 1280, height: 720 }],
	["MiniMax-Hailuo-2.3", "video", "38.8", { width: 1366, height: 768 }],
	["gemini-omni-flash-preview-official", "video", "48", { width: 1280, height: 720 }],
	["gemini-omni-1.1-flash-preview-official", "video", "16.2204", { width: 640, height: 360 }],
	// Batch 2, 2026-12-09: the hedged pages under rule 5, then legacy Kling under rule 6.
	["viduq3-pro", "video", "6.4284", { width: 960, height: 528 }],
	["viduq3-turbo", "video", "5", { width: 960, height: 528 }],
	["kling-v3-omni", "video", "36", { width: 1280, height: 720 }],
	["kling-v2-6", "video", "32.2", { width: 1280, height: 720 }],
	["kling-3.0-turbo", "video", "48", { width: 1280, height: 720 }],
	["kling-v3", "video", "36", { width: 1280, height: 720 }],
] as const;
// Each rule 6 record writes its acceptance criteria and its judgement against them into its notes.
const legacyKling = ["kling-v2-6", "kling-3.0-turbo", "kling-v3"] as const;
const recordFile = (model: string) =>
	JSON.parse(readFileSync(new URL(`${model}.check.json`, import.meta.url), "utf8"));

describe("each 2026-12-09 paid check record that settled MP4 (rule 3, *Record*)", () => {
	test.each(settled)(
		"%s passed every identity fact, settled its charge and returned one MP4",
		(model, object, credits, frame) => {
			const record = recordFile(model);
			expect(record).toMatchObject({ model, date: "2026-12-09", outcome: "mp4" });
			// It ran under the page and status guide Siluet pins now.
			const pin = inventory.text.find((entry) => entry.model === model);
			expect(record.page.sha256).toBe(pin?.sha256);
			expect(record.statusGuide.sha256).toBe(videoStatusGuide.sha256);
			expect(record.request.body.model).toBe(model);
			// The acknowledgement carries the page's submit object, the exact model and the task ID,
			// matching task_id where it carries one.
			const ack = record.acknowledgement;
			expect(ack.status).toBe(200);
			expect(ack.body).toMatchObject({ object, model, id: "tsk_vid_REDACTED" });
			if ("task_id" in ack.body) expect(ack.body.task_id).toBe(ack.body.id);
			// A business ID it sent comes back unchanged.
			const business = record.request.body.client_business_id;
			for (const read of record.reads) {
				expect(read.body).toMatchObject({
					id: "tsk_vid_REDACTED",
					model,
					object: "generation.task",
				});
				if ("client_business_id" in read.body) expect(read.body.client_business_id).toBe(business);
			}
			const last = record.reads.at(-1);
			expect(last.body).toMatchObject({ status: "completed", result: { type: "video" } });
			expect(last.body.result.data).toEqual([{ url: "https://REDACTED", format: "mp4" }]);
			expect(last.body).not.toHaveProperty("billing");
			expect(last.billing).toMatchObject({ status: "settled", credits });
			expect(record.file.frame).toEqual(frame);
			expect(["isom", "mp42"]).toContain(record.file.brand);
			expect(record.download).toMatchObject({
				status: 200,
				bytes: record.file.bytes,
				sha256: record.file.sha256,
				contentType: "video/mp4",
			});
		},
	);

	test.each(legacyKling)(
		"%s records its rule 6 criteria by digest, bound to its page and guide, and passed every one",
		(model) => {
			const record = recordFile(model);
			const [criteria, judgement] = record.notes.map(({ note }: { note: string }) => note);
			// The criteria are identified by their SHA-256. Their write time shares the POST's second,
			// so it cannot order them; the owner's heads-up establishes that they preceded the POST.
			expect(criteria).toMatch(/\(sha256 [0-9a-f]{64}\), before the POST at /);
			expect(criteria).toContain(`bound to page \`${record.page.sha256}\``);
			expect(criteria).toContain(`status guide \`${record.statusGuide.sha256}\``);
			// A7 allows the empty status the acknowledgement carried.
			expect(criteria).toContain("A7 now also allows the empty string");
			expect(record.acknowledgement.body).toMatchObject({ object: "video", status: "" });
			expect(judgement).toContain("All of A1–A8 and R1–R4 passed.");
			expect(JSON.parse(String(/\{.*?\}(?=\.)/.exec(judgement)?.[0]))).toMatchObject({
				A4label: "video",
				A7value: '""',
				R4format: true,
			});
		},
	);

	// Rule 6 asks for every other fact to be pinned before the POST and for the criteria to be
	// committed or given in the owner's heads-up: the spec carries both, durably, per ID.
	const spec = readFileSync(
		new URL("../../../../../docs/SPEC-catalog-engine.md", import.meta.url),
		"utf8",
	);
	const preRule6 = spec.slice(spec.indexOf("*Rule 6 pre-POST evidence.*"));
	test("the spec rests rule 6's pre-POST criteria on the owner's heads-up, not the record times", () => {
		expect(preRule6).toContain(
			"The owner's heads-ups establish that the criteria preceded each POST",
		);
		expect(preRule6).toContain("Future rule 6 records keep millisecond write times");
	});
	test.each(legacyKling)(
		"%s's pre-POST criteria and facts are cited in the spec, and its notes bind that page",
		(model) => {
			const record = recordFile(model);
			const [criteria] = record.notes.map(({ note }: { note: string }) => note);
			const [, digest] = /\(sha256 ([0-9a-f]{64})\)/.exec(criteria) ?? [];
			expect(preRule6).toContain(`\`${digest.slice(0, 7)}\``);
			expect(preRule6).toContain(`\`${record.page.sha256.slice(0, 7)}\``);
			// The count note and D4 state bound now read the same page the criteria were bound to.
			const row = toapisVideoQueueRowFor({
				provider: "toapis",
				model,
				route: "POST /v1/videos/generations",
				operation: "text-to-video",
			});
			expect(row?.countNote).toEqual({
				page: record.page.sha256,
				statusGuide: record.statusGuide.sha256,
			});
			expect(row?.page?.sha256).toBe(record.page.sha256);
			expect(row?.d4).toEqual({ d4: "open-absent" });
		},
	);
});

describe("the container note (decision rule 3)", () => {
	test.each(settled.map(([model]) => model))(
		"%s's note binds its own record and the current page and status guide",
		(model) => {
			const note = containerNotes.find((entry) => entry.model === model);
			const record = containerRecords.find((entry) => entry.model === model);
			if (!note || !record) throw new Error(`Missing ${model}'s note.`);
			expect(note).toEqual({
				model,
				reviewed: "2026-12-10",
				record: containerRecordDigest(record),
				page: String(inventory.text.find((entry) => entry.model === model)?.sha256),
				statusGuide: videoStatusGuide.sha256,
			});
		},
	);

	test("the records awaiting a decision stay unbound", () => {
		for (const model of [
			"wan2.6",
			"kling-4.0",
			"kling-4.0-flash",
			"MiniMax-Hailuo-02",
			"kling-video-o1",
		]) {
			expect(containerNotes.some((note) => note.model === model)).toBe(false);
			expect(containerRecords.some((record) => record.model === model)).toBe(false);
		}
	});

	test("binds each ID's record, page and status guide digests, and lets both rows queue", () => {
		for (const key of [wanTextKey, wanPrimeTextKey]) {
			const note = containerNotes.find((entry) => entry.model === key.model);
			const record = containerRecords.find((entry) => entry.model === key.model);
			if (!note || !record) throw new Error(`Missing ${key.model}'s note.`);
			expect(note.record).toBe(containerRecordDigest(record));
			expect(row(key).containerNote).toEqual({
				record: note.record,
				page: String(wanPage),
				statusGuide: videoStatusGuide.sha256,
				recordRanUnder: ranUnder,
			});
			expect(note.reviewed).toBe("2026-12-09");
			expect(containerNoteProblem(row(key))).toBeNull();
		}
	});

	test("a stale status guide, page or record digest, or a dropped note, leaves the row Review-only", () => {
		const wan = row(wanTextKey);
		expect(containerNoteProblem(wan, "f".repeat(64))).toBe(containerNoteBlocker);
		expect(
			containerNoteProblem({ ...wan, page: { accessed: "2027-01-01", sha256: "0".repeat(64) } }),
		).toBe(containerNoteBlocker);
		const edited = { ...standard, file: { ...standard.file, frame: { width: 853, height: 480 } } };
		expect(containerNoteProblem(wan, videoStatusGuide.sha256, [edited, prime])).toBe(
			containerNoteBlocker,
		);
		expect(
			containerNoteProblem(wan, videoStatusGuide.sha256, [{ ...standard, outcome: "mov" }]),
		).toBe(containerNoteBlocker);
		expect(containerNoteProblem({ ...wan, containerNote: null })).toBe(containerNoteBlocker);
	});

	test("a rebind holds only while the record ran under the digests the note names", () => {
		const wan = row(wanTextKey);
		const note = wan.containerNote;
		if (!note) throw new Error("Missing Wan's container note.");
		// Without the earlier digests the record no longer matches the page and guide it names.
		const { recordRanUnder: _, ...bare } = note;
		expect(containerNoteProblem({ ...wan, containerNote: bare })).toBe(containerNoteBlocker);
		for (const stale of [
			{ ...ranUnder, page: "0".repeat(64) },
			{ ...ranUnder, statusGuide: "f".repeat(64) },
		])
			expect(
				containerNoteProblem({ ...wan, containerNote: { ...note, recordRanUnder: stale } }),
			).toBe(containerNoteBlocker);
		// A record that ran under the current pins needs no carried digests.
		const current = {
			...standard,
			page: { ...standard.page, sha256: String(wanPage) },
			statusGuide: { ...standard.statusGuide, sha256: videoStatusGuide.sha256 },
		};
		expect(
			containerNoteProblem(
				{ ...wan, containerNote: { ...bare, record: containerRecordDigest(current) } },
				videoStatusGuide.sha256,
				[current, prime],
			),
		).toBeNull();
	});

	test("a record for wan3.0-video alone leaves Prime Review-only", () => {
		expect(containerNoteProblem(row(wanTextKey), videoStatusGuide.sha256, [standard])).toBeNull();
		expect(containerNoteProblem(row(wanPrimeTextKey), videoStatusGuide.sha256, [standard])).toBe(
			containerNoteBlocker,
		);
		// Standard's record never stands in for Prime's, even under Prime's model name.
		expect(
			containerNoteProblem(row(wanPrimeTextKey), videoStatusGuide.sha256, [
				{ ...standard, model: "wan3.0-video-prime" },
			]),
		).toBe(containerNoteBlocker);
	});

	test("rows without a paid-check container carry no note", () => {
		const flash = toapisVideoQueueRowFor({ ...wanTextKey, model: "seedance-2-5-flash" });
		expect(flash?.containerNote).toBeUndefined();
		expect(flash && containerNoteProblem(flash)).toBeNull();
	});
});
