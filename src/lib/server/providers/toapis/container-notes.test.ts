import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { filteringFields } from "../../../shared/media-catalog/filtering";
import { wanPrimeTextKey, wanTextKey } from "../../../shared/media-catalog/toapis-video-rows";
import { labelFrame } from "../../../shared/video-studio/frame-geometry";
import { fitsLabelFrame } from "../../../shared/video-studio/frame-limits";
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
import wan26 from "./wan2.6.check.json";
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

// Hailuo 02's first attempt, rule 3's cheapest request at 512P, was refused on 2026-12-09. The
// owner approved one retry at 768P (decisions, owner decisions 2026-12-10), which settled MP4.
describe("MiniMax-Hailuo-02's owner-approved retry (rule 3)", () => {
	const first = recordFile("MiniMax-Hailuo-02");
	const retry = recordFile("MiniMax-Hailuo-02.retry");
	const pin = inventory.text.find((entry) => entry.model === "MiniMax-Hailuo-02");

	test("the refused first attempt is kept, read nothing and binds nothing", () => {
		expect(first).toMatchObject({ date: "2026-12-09", outcome: "other", reads: [] });
		expect(first.request.body.resolution).toBe("512P");
		expect(first.acknowledgement).toMatchObject({ status: 400, body: { data: null } });
		expect(first.estimate.credits).toBe("11.6");
		expect(containerRecords.filter(({ model }) => model === "MiniMax-Hailuo-02")).toEqual([retry]);
	});

	test("the retry sent the first attempt's body at 768P once, ran under the same pins and settled MP4", () => {
		expect(retry).toMatchObject({ model: "MiniMax-Hailuo-02", date: "2026-12-10", outcome: "mp4" });
		expect(retry.request.body).toEqual({ ...first.request.body, resolution: "768P" });
		expect(retry.page).toEqual(first.page);
		expect(retry.statusGuide).toEqual(first.statusGuide);
		expect(retry.page.sha256).toBe(pin?.sha256);
		expect(retry.statusGuide.sha256).toBe(videoStatusGuide.sha256);
		expect(retry.notes[0].note).toContain("owner's express approval");
		// The page documents `video` on submit (168), and every read is generation.task.
		expect(retry.acknowledgement).toMatchObject({
			status: 200,
			body: { object: "video", model: "MiniMax-Hailuo-02", id: "tsk_vid_REDACTED" },
		});
		expect(retry.acknowledgement.body.task_id).toBe(retry.acknowledgement.body.id);
		for (const read of retry.reads)
			expect(read.body).toMatchObject({
				id: "tsk_vid_REDACTED",
				model: "MiniMax-Hailuo-02",
				object: "generation.task",
			});
		const last = retry.reads.at(-1);
		expect(last.body).toMatchObject({ status: "completed", result: { type: "video" } });
		expect(last.body.result.data).toEqual([{ url: "https://REDACTED", format: "mp4" }]);
		expect(last.billing).toEqual({ status: "settled", credits: "38.8", cost_usd: "0.194" });
		expect(retry.download).toMatchObject({
			status: 200,
			bytes: 693_112,
			sha256: "df99bc796236d3c114997b05a5ddd251303260e1291db21a74350c21e90607dc",
			contentType: "video/mp4",
		});
		expect(retry.file).toMatchObject({
			sha256: retry.download.sha256,
			bytes: 693_112,
			brand: "isom",
			frame: { width: 1366, height: 768 },
			duration: 5.875,
			tracks: [{ type: "video", samples: 141 }],
		});
	});

	test("its note binds the retry, the page and the status guide, and the text key stays held on frames", () => {
		const note = containerNotes.find(({ model }) => model === "MiniMax-Hailuo-02");
		expect(note).toEqual({
			model: "MiniMax-Hailuo-02",
			reviewed: "2026-12-10",
			record: containerRecordDigest(retry),
			page: String(pin?.sha256),
			statusGuide: videoStatusGuide.sha256,
		});
		expect(pin && "firstMissing" in pin && pin.firstMissing).toMatch(/^frames: /);
	});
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

	test("kling-video-o1's refused check is kept, settles nothing and binds nothing", () => {
		const record = recordFile("kling-video-o1");
		expect(record).toMatchObject({ date: "2026-12-10", outcome: "other" });
		// Its one read, a read-only lookup by the business ID, found no task; the charge stays open.
		expect(record.reads).toEqual([
			{
				at: "2026-12-10T13:11:43.612Z",
				status: 404,
				body: { code: "task_not_found", message: "Task not found.", data: null },
			},
		]);
		expect(record.notes.at(-1).note).toContain("the 36-credit estimate stays provisional");
		expect(record.estimate.credits).toBe("36");
		// Rule 3's cheapest text request, sent once with Siluet's own business ID.
		expect(record.request.body).toEqual({
			model: "kling-video-o1",
			prompt: "A paper boat drifts across a still pond at dawn.",
			mode: "std",
			duration: 3,
			aspect_ratio: "16:9",
			client_business_id: "siluet-check-645adde0-8fca-46cf-9d75-8a30797c285d",
		});
		expect(record.acknowledgement).toMatchObject({
			status: 400,
			body: { code: "fail_to_fetch_task", data: null },
		});
		expect(record.acknowledgement.body).not.toHaveProperty("id");
		expect(record.page.sha256).toBe(
			inventory.text.find((entry) => entry.model === "kling-video-o1")?.sha256,
		);
		expect(record.notes.at(-1).note).toContain("needs the owner's express approval");
		expect(containerNotes.some((note) => note.model === "kling-video-o1")).toBe(false);
		expect(containerRecords.some((entry) => entry.model === "kling-video-o1")).toBe(false);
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

// Rule 7 (2026-12-10): checks acknowledged with `video` on pages that state `generation.task`
// without a hedge. Each record keeps the outcome it recorded; its note records the adoption, the
// page's statement at the digest the record ran under and D6's result on the kept clip.
const adopted = [
	{
		model: "wan2.6",
		line: 205,
		quote: "Object type, always `generation.task`",
		body: {
			duration: 2,
			resolution: "720p",
			aspect_ratio: "16:9",
			audio: true,
			watermark: false,
			prompt_extend: true,
		},
		credits: "24",
		frame: { width: 1920, height: 1080 },
		duration: 2.035,
	},
	...(["kling-4.0", "kling-4.0-flash"] as const).map((model) => ({
		model,
		line: model === "kling-4.0" ? 197 : 170,
		quote: '"object": "generation.task",',
		body: {
			duration: 3,
			resolution: "720p",
			dynamic_range: "sdr",
			aspect_ratio: "16:9",
			watermark: false,
			client_business_id: expect.stringMatching(/^siluet-check-[0-9a-f-]{36}$/),
		},
		credits: model === "kling-4.0" ? "94.2" : "56.4",
		frame: { width: 1280, height: 720 },
		duration: 3.042,
	})),
];
type Adopted = (typeof adopted)[number];
const adoptedModels = adopted.map(({ model }) => model);
/** The fields `containerNoteProblem` reads, as a row built from the ID's own note would carry them. */
const adoptedRow = (model: string) => {
	const note = containerNotes.find((entry) => entry.model === model);
	if (!note) throw new Error(`Missing ${model}'s note.`);
	const { model: _, reviewed: __, ...containerNote } = note;
	return {
		key: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		},
		page: { accessed: "2026-12-09", sha256: note.page },
		containerNote,
	} as const;
};
const adoptedRecord = (model: string) => {
	const record = containerRecords.find((entry) => entry.model === model);
	if (!record) throw new Error(`Missing ${model}'s record.`);
	return record;
};

describe("rule 7 adopts the three video acknowledgements on unhedged pages", () => {
	test.each(adopted)(
		"$model keeps outcome other, sent its prescribed body once and recovered read-only",
		({ model, body, credits }: Adopted) => {
			const record = recordFile(model);
			expect(record).toMatchObject({ model, date: "2026-12-09", outcome: "other" });
			expect(record.request.body).toEqual({
				model,
				prompt: "A paper boat drifts across a still pond at dawn.",
				...body,
			});
			// One POST; the task was recovered by its ID alone, read-only.
			expect(record.notes[0].note).toBe(
				"acknowledgement not accepted by the submit rule; read-only recovery by task id for the charge only; no POST",
			);
			expect(record.notes[1].note).toContain("Every other identity fact passed");
			expect(record.notes[1].note).toContain("D6 passed");
			// It ran under the page and status guide Siluet pins now.
			const pin = inventory.text.find((entry) => entry.model === model);
			expect(record.page.sha256).toBe(pin?.sha256);
			expect(record.statusGuide.sha256).toBe(videoStatusGuide.sha256);
			expect(record.reads.at(-1).billing).toMatchObject({ status: "settled", credits });
		},
	);

	test.each(adopted)(
		"$model's note binds its record, page and guide, and records the adoption and D6 on the clip",
		({ model, line, quote, frame, duration }: Adopted) => {
			const note = containerNotes.find((entry) => entry.model === model);
			const record = adoptedRecord(model);
			expect(note).toEqual({
				model,
				reviewed: "2026-12-10",
				record: containerRecordDigest(record),
				page: String(inventory.text.find((entry) => entry.model === model)?.sha256),
				statusGuide: videoStatusGuide.sha256,
				rule7: {
					page: { line, quote },
					d6: { ran: "2026-12-10", clip: record.file.sha256, passed: true, frame, duration },
				},
			});
			expect(record.file).toMatchObject({ frame, duration });
			expect(containerNoteProblem(adoptedRow(model))).toBeNull();
		},
	);

	test.each(adoptedModels)("%s without its rule 7 adoption is held: outcome other", (model) => {
		const row = adoptedRow(model);
		const { rule7: _, ...bare } = row.containerNote;
		expect(containerNoteProblem({ ...row, containerNote: bare })).toBe(containerNoteBlocker);
	});

	test("Wan 2.6's measured frame fits D6 on the recorded text selection without the production D4 field", () => {
		const row = adoptedRow(wan26.model);
		expect(wan26.request.url).toBe("https://toapis.com/v1/videos/generations");
		expect(containerNoteProblem(row)).toBeNull();
		expect(wan26.file.frame).toEqual({ width: 1920, height: 1080 });
		expect(fitsLabelFrame(wan26.file.frame)).toBe(true);
		const d4Field = filteringFields.toapis;
		expect(wan26.request.body).not.toHaveProperty(d4Field);
		const productionWire = { ...wan26.request.body, [d4Field]: false };
		// The production wire differs even with every creator-controlled value held at the check.
		const productionRecord = { ...wan26, request: { ...wan26.request, body: productionWire } };
		expect(containerNoteProblem(row, videoStatusGuide.sha256, [productionRecord])).toBe(
			containerNoteBlocker,
		);
		const queued = toapisVideoQueueRowFor(row.key);
		expect(queued?.fixed).toEqual({ disable_nsfw: false });
		expect(queued?.fields.map(({ wire }) => wire)).toEqual([
			"duration",
			"size",
			"audio",
			"watermark",
			"prompt_extend",
			"seed",
		]);
	});

	// Each edit contradicts rule 3 or rule 7 and leaves the row Review-only.
	type Record7 = ReturnType<typeof adoptedRecord>;
	const ack = (record: Record7, edit: object) =>
		({
			...record,
			acknowledgement: {
				...record.acknowledgement,
				body: { ...record.acknowledgement?.body, ...edit },
			},
		}) as Record7;
	const read = (record: Record7, index: number, edit: object) => ({
		...record,
		reads: record.reads?.map((entry, at) =>
			at === (index < 0 ? (record.reads?.length ?? 0) + index : index)
				? { ...entry, body: { ...entry.body, ...edit } }
				: entry,
		),
	});
	const completed = (record: Record7, result: unknown) => read(record, -1, { result });
	// One representative runs the matrix: kling-4.0's record carries a task_id and a business ID,
	// so every check applies to it. Each record's own binding passes in the tests above.
	const representative = "kling-4.0";
	/** The record with one more read before its last, copied from its first, at another status. */
	const withRead = (
		record: Record7,
		{ status, ...edit }: { status: number } & Record<string, unknown>,
	) => {
		const reads = record.reads ?? [];
		const extra = { ...reads[0], status, body: { ...reads[0].body, ...edit } };
		return { ...record, reads: [...reads.slice(0, -1), extra, ...reads.slice(-1)] } as Record7;
	};
	const passes = (record: Record7) => {
		const row = adoptedRow(representative);
		const containerNote = { ...row.containerNote, record: containerRecordDigest(record) };
		return containerNoteProblem({ ...row, containerNote }, videoStatusGuide.sha256, [record]);
	};
	const contradictions: [string, (record: Record7) => Record7][] = [
		["a generation.task acknowledgement", (record) => ack(record, { object: "generation.task" })],
		["a mismatched task_id", (record) => ack(record, { task_id: "tsk_vid_other" })],
		["another model in the acknowledgement", (record) => ack(record, { model: "kling-v3" })],
		["an acknowledgement without a task ID", (record) => ack(record, { id: null })],
		[
			"an acknowledgement that is not a success",
			(record) =>
				({ ...record, acknowledgement: { ...record.acknowledgement, status: 500 } }) as Record7,
		],
		// The adapter's submit checks (`video.ts`): the business ID sent, no error, success not false.
		[
			"an acknowledgement for another business ID",
			(record) => ack(record, { client_business_id: "siluet-other" }),
		],
		["an acknowledgement with an error", (record) => ack(record, { error: { code: "internal" } })],
		["an acknowledgement with success false", (record) => ack(record, { success: false })],
		["a status read that says video", (record) => read(record, 0, { object: "video" })],
		["a status read for another task", (record) => read(record, 0, { id: "tsk_vid_other" })],
		[
			"a status read whose task_id is not its id",
			(record) => read(record, 0, { task_id: "tsk_vid_other" }),
		],
		[
			"a completed read whose task_id is not its id",
			(record) => read(record, -1, { task_id: "tsk_vid_other" }),
		],
		["a status read for another model", (record) => read(record, 0, { model: "wan3.0-video" })],
		["a last read that is not completed", (record) => read(record, -1, { status: "in_progress" })],
		[
			"an image result",
			(record) => completed(record, { type: "image", data: [{ format: "mp4" }] }),
		],
		[
			"two mp4 items",
			(record) =>
				completed(record, { type: "video", data: [{ format: "mp4" }, { format: "mp4" }] }),
		],
		["a mov item", (record) => completed(record, { type: "video", data: [{ format: "mov" }] })],
		[
			"a padded mp4 format",
			(record) => completed(record, { type: "video", data: [{ format: " mp4" }] }),
		],
		[
			"no format",
			(record) => completed(record, { type: "video", data: [{ url: "https://REDACTED" }] }),
		],
		[
			"a download that is not the file",
			(record) =>
				({ ...record, download: { ...record.download, sha256: "0".repeat(64) } }) as Record7,
		],
		[
			"another request model",
			(record) => ({
				...record,
				request: { body: { ...record.request?.body, model: "kling-v3" } },
			}),
		],
		["no status reads", (record) => ({ ...record, reads: [] })],
		// Every successful read carries an envelope the adapter checks, not only a 200.
		[
			"a 201 read naming another model",
			(record) => withRead(record, { status: 201, model: "kling-v3" }),
		],
		["a 201 read that says video", (record) => withRead(record, { status: 201, object: "video" })],
		["a read with success false", (record) => read(record, 0, { success: false })],
		[
			"an in-progress read with an error",
			(record) => read(record, 0, { error: { code: "internal" } }),
		],
		["a read with an unknown status", (record) => read(record, 0, { status: "paused" })],
	];
	test.each(contradictions)("%s on the representative record is held", (_, edit) => {
		const record = edit(adoptedRecord(representative));
		const row = adoptedRow(representative);
		// The note binds the edited record, so only rule 3 and rule 7 can refuse it.
		const containerNote = { ...row.containerNote, record: containerRecordDigest(record) };
		expect(containerNoteProblem({ ...row, containerNote }, videoStatusGuide.sha256, [record])).toBe(
			containerNoteBlocker,
		);
	});

	test.each([
		["an acknowledgement with error null", (record: Record7) => ack(record, { error: null })],
		["an acknowledgement with success true", (record: Record7) => ack(record, { success: true })],
		[
			"a 201 acknowledgement",
			(record: Record7) =>
				({ ...record, acknowledgement: { ...record.acknowledgement, status: 201 } }) as Record7,
		],
		// A 429 or a 5xx is transient: whatever it carries is no task envelope.
		[
			"a 429 read with a foreign body",
			(record: Record7) => withRead(record, { status: 429, model: "kling-v3", object: "error" }),
		],
		[
			"a 503 read with a foreign body",
			(record: Record7) => withRead(record, { status: 503, id: "tsk_vid_other" }),
		],
	])("%s on the representative record passes, as the adapter accepts it", (_, edit) => {
		expect(passes(edit(adoptedRecord(representative)))).toBeNull();
	});

	test("an uppercase MP4 format passes: it is compared case-insensitively", () => {
		const record = completed(adoptedRecord("wan2.6"), {
			type: "video",
			data: [{ url: "https://REDACTED", format: "MP4" }],
		});
		const row = adoptedRow("wan2.6");
		const containerNote = { ...row.containerNote, record: containerRecordDigest(record) };
		expect(
			containerNoteProblem({ ...row, containerNote }, videoStatusGuide.sha256, [record]),
		).toBeNull();
	});

	test("a business ID read must carry the ID the check sent", () => {
		const record = read(adoptedRecord("kling-4.0"), 3, { client_business_id: "siluet-other" });
		const row = adoptedRow("kling-4.0");
		const containerNote = { ...row.containerNote, record: containerRecordDigest(record) };
		expect(containerNoteProblem({ ...row, containerNote }, videoStatusGuide.sha256, [record])).toBe(
			containerNoteBlocker,
		);
	});

	test("the adoption needs an unhedged page statement and D6's result on this record's file", () => {
		const row = adoptedRow("kling-4.0");
		const rule7 = row.containerNote.rule7;
		if (!rule7) throw new Error("Missing kling-4.0's adoption.");
		const held = (edit: object) =>
			containerNoteProblem({
				...row,
				containerNote: { ...row.containerNote, rule7: { ...rule7, ...edit } },
			});
		// A hedged statement belongs to rule 5, not rule 7.
		expect(held({ page: { line: 197, quote: "Object type, usually `generation.task`" } })).toBe(
			containerNoteBlocker,
		);
		expect(held({ page: { line: 197, quote: '"object": "video",' } })).toBe(containerNoteBlocker);
		// D6 must have passed on this record's clip, and read this record's frame and duration.
		for (const d6 of [
			{ ...rule7.d6, clip: "0".repeat(64) },
			{ ...rule7.d6, passed: false },
			{ ...rule7.d6, frame: { width: 1920, height: 1080 } },
			{ ...rule7.d6, duration: 5.042 },
		])
			expect(held({ d6 })).toBe(containerNoteBlocker);
	});

	test("only D6's literal clip digest attests: a record's own D6 note never stands in", () => {
		const row = adoptedRow("kling-4.0-flash");
		const rule7 = row.containerNote.rule7;
		if (!rule7) throw new Error("Missing kling-4.0-flash's adoption.");
		// The record's notes say "D6 passed", but a note's text names no clip, so a rebound record
		// could carry it to another file.
		expect(
			adoptedRecord("kling-4.0-flash").notes?.some(({ note }) => note.includes("D6 passed")),
		).toBe(true);
		const fallback = {
			...row,
			containerNote: {
				...row.containerNote,
				rule7: { ...rule7, d6: { recordNote: "D6 passed" } } as unknown as typeof rule7,
			},
		};
		expect(containerNoteProblem(fallback)).toBe(containerNoteBlocker);
	});
});

test("a re-pin drops a rule 7 adoption: a host-only rebind never carries it", () => {
	const row = adoptedRow("kling-4.0");
	const { page, statusGuide } = row.containerNote;
	const ranUnder = { page, statusGuide };
	const newPage = "0".repeat(64);
	const newGuide = "f".repeat(64);
	// The rebind a rule 3 note may carry after a host-only re-pin of either digest.
	for (const [pin, guide] of [
		[newPage, statusGuide],
		[page, newGuide],
		[newPage, newGuide],
	] as const) {
		const rebound = {
			...row,
			page: { ...row.page, sha256: pin },
			containerNote: {
				...row.containerNote,
				page: pin,
				statusGuide: guide,
				recordRanUnder: ranUnder,
			},
		};
		expect(containerNoteProblem(rebound, guide)).toBe(containerNoteBlocker);
	}
	// Even naming the current digests, an adopted note may not carry earlier ones.
	expect(
		containerNoteProblem({
			...row,
			containerNote: { ...row.containerNote, recordRanUnder: ranUnder },
		}),
	).toBe(containerNoteBlocker);
});

test("each rule 7 note states the clip SHA-256 its D6 run observed, not one read from its record", () => {
	// Observed on 2026-12-10 when D6 ran on each clip kept outside Git.
	const observed = {
		"wan2.6": "49bb5d67444463d4dcd9e4871c3a68d0861e5d9bb731d6e9fc58147e4b721772",
		"kling-4.0": "57aa1e7cff3d82f4fd38f2f9519cf0c4af1358a77f642f7bc3219312a9fec472",
		"kling-4.0-flash": "47dd8787d16cd486475398cafda58d30c527e83c989fd3933935a1c406a41592",
	};
	const source = readFileSync(new URL("container-notes.ts", import.meta.url), "utf8");
	for (const [model, clip] of Object.entries(observed)) {
		const d6 = containerNotes.find((note) => note.model === model)?.rule7?.d6;
		expect(d6?.clip).toBe(clip);
		expect(source).toContain(`"${clip}"`);
	}
	// The note's clip is a literal, so a record edited to name another file no longer matches it.
	expect(source).not.toMatch(/clip: \w+\.file\.sha256/);
	const record = adoptedRecord("kling-4.0");
	const other = "1".repeat(64);
	const edited = {
		...record,
		file: { ...record.file, sha256: other },
		download: record.download && { ...record.download, sha256: other },
	} as typeof record;
	const row = adoptedRow("kling-4.0");
	expect(
		containerNoteProblem(
			{ ...row, containerNote: { ...row.containerNote, record: containerRecordDigest(edited) } },
			videoStatusGuide.sha256,
			[edited],
		),
	).toBe(containerNoteBlocker);
});
