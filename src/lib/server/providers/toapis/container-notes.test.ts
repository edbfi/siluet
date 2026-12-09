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

describe("the container note (decision rule 3)", () => {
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
