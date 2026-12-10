import { describe, expect, test } from "bun:test";
import type { FilePhase } from "../../db/file-attempt";
import { type Reply, receipt, start, uploadRun } from "./upload-retries.fixture";

// SPEC-upload-activity §9 slice 3, through the dispatcher and the real upload transport.
const cloudflare524 =
	"<!DOCTYPE html><html><head><title>api.poyo.ai | 524: A timeout occurred</title></head><body>Cloudflare Ray ID</body></html>";
const cloudflare502 =
	"<!DOCTYPE html><html><head><title>502 Bad gateway</title></head><body>cloudflare</body></html>";

type Row = {
	name: string;
	provider: "poyo" | "toapis";
	first: Reply;
	/** Answered POSTs the first attempt makes. */
	answered: number;
	sent: boolean;
};
const retried: Row[] = [
	{
		name: "row 3, refused connect (proven unsent)",
		provider: "poyo",
		first: { fail: "ECONNREFUSED", read: false },
		answered: 0,
		sent: false,
	},
	{
		name: "row 3, rejected certificate (proven unsent)",
		provider: "toapis",
		first: { fail: "DEPTH_ZERO_SELF_SIGNED_CERT", read: false },
		answered: 0,
		sent: false,
	},
	{
		name: "row 3, reset before any pull (uncertain)",
		provider: "poyo",
		first: { fail: "ECONNRESET", read: false },
		answered: 0,
		sent: true,
	},
	{
		name: "row 4, a success before the whole body",
		provider: "toapis",
		first: { ...receipt("toapis", 9), early: true },
		answered: 1,
		sent: true,
	},
	{
		name: "row 5, the connection ends after the body",
		provider: "poyo",
		first: { fail: "ECONNRESET", read: true },
		answered: 0,
		sent: true,
	},
	{
		name: "row 5, a 2xx with no JSON object",
		provider: "toapis",
		first: { status: 200, text: "OK" },
		answered: 1,
		sent: true,
	},
	{
		name: "row 5, a receipt cut while it is read",
		provider: "poyo",
		first: { ...receipt("poyo", 9), cut: true },
		answered: 1,
		sent: true,
	},
	{
		name: "row 6, read_request_body_failed",
		provider: "toapis",
		first: { status: 400, body: { success: false, error: { code: "read_request_body_failed" } } },
		answered: 1,
		sent: true,
	},
	{
		name: "row 7, ToAPIs nested rate limit without success",
		provider: "toapis",
		first: {
			status: 429,
			body: { error: { code: "rate_limit_exceeded", type: "rate_limit_error" } },
		},
		answered: 1,
		sent: true,
	},
	{
		name: "row 7, Poyo.ai detail-only 500",
		provider: "poyo",
		first: { status: 500, body: { detail: "Failed to write file to storage" } },
		answered: 1,
		sent: true,
	},
	{
		name: "row 7, Cloudflare HTML 502",
		provider: "poyo",
		first: { status: 502, text: cloudflare502 },
		answered: 1,
		sent: true,
	},
	{
		name: "row 8, Cloudflare HTML 524",
		provider: "poyo",
		first: { status: 524, text: cloudflare524 },
		answered: 1,
		sent: true,
	},
];

describe("retried rows", () => {
	for (const row of retried)
		test(`${row.name} is retried once and the job goes on`, async () => {
			const run = await uploadRun(row.provider, [row.first, receipt(row.provider)]);
			expect(run.posts).toHaveLength(row.answered + 1);
			expect(run.edits).toBe(1);
			expect(run.job.file_phase).toBe("edit-unknown");
			expect(run.slots).toEqual([
				{
					position: 1,
					outcome: "stored",
					attempts: row.sent ? 2 : 1,
					uncertain: row.sent ? 1 : 0,
				},
			]);
			// Backoff before retry 1 is 1–2 s; the random factor here is its floor.
			expect(run.slept).toEqual([1000]);
			const failed = run.events.find((event) => event.type === "upload.attempt.failed");
			expect(failed?.attempt).toEqual(row.sent ? { n: 1, of: 6 } : null);
			expect(failed?.detail?.sent).toBe(row.sent ? undefined : false);
			// Every sent Poyo.ai attempt keeps its window start; a proven-unsent one is returned.
			if (row.provider === "poyo") expect(run.windowStarts).toHaveLength(row.sent ? 2 : 1);
			// The uncertain window spans the uncertain attempt.
			if (row.sent) expect(run.job.uncertain_from).toBe(start);
			else expect(run.job.uncertain_from).toBeNull();
		});
});

describe("rows that stop", () => {
	const stops: [string, "poyo" | "toapis", Reply, FilePhase, string, number][] = [
		[
			"row 1, an error status holding data",
			"poyo",
			{ status: 500, body: { success: false, code: 500, data: { file_id: "x" } } },
			"upload-unknown",
			"unknown",
			1,
		],
		[
			"row 1, a 429 holding a URL",
			"toapis",
			{
				status: 429,
				body: { error: { code: "rate_limit_exceeded" }, url: "https://files.example.org/x" },
			},
			"upload-unknown",
			"unknown",
			1,
		],
		[
			"row 1, a contradictory receipt",
			"poyo",
			{ status: 200, body: { success: true, code: 201, data: {} } },
			"upload-unknown",
			"unknown",
			1,
		],
		[
			"row 1, a redirect",
			"poyo",
			{ status: 307, headers: { location: "https://elsewhere.example.org/" } },
			"upload-unknown",
			"unknown",
			1,
		],
		[
			"row 9, a Poyo.ai 402 outside its envelope",
			"poyo",
			{ status: 402, text: "Payment Required" },
			"upload-unknown",
			"unknown",
			1,
		],
		[
			"row 10, a documented rejection",
			"poyo",
			{ status: 400, body: { success: false, code: 400 } },
			"upload-rejected",
			"rejected",
			0,
		],
		[
			"row 10, a ToAPIs quota code",
			"toapis",
			{ status: 402, body: { error: { code: "insufficient_user_quota" } } },
			"upload-rejected",
			"rejected",
			0,
		],
		[
			"row 11, confirmed storage with a mismatched size",
			"poyo",
			receipt("poyo", 1, { file_size: 2 }),
			"stored",
			"unusable",
			0,
		],
		[
			"row 12, an unknown 404",
			"toapis",
			{ status: 404, body: { success: false, message: "Not found" } },
			"upload-unknown",
			"unknown",
			1,
		],
	];
	for (const [name, provider, reply, phase, outcome, uncertain] of stops)
		test(`${name} stops after one POST and sends no model request`, async () => {
			const run = await uploadRun(provider, [reply, receipt(provider)]);
			expect(run.posts).toHaveLength(1);
			expect(run.edits).toBe(0);
			expect(run.job.file_phase).toBe(phase);
			expect(run.slots).toEqual([{ position: 1, outcome, attempts: 1, uncertain }]);
			expect(run.slept).toEqual([]);
			expect(run.events.map((event) => event.type)).toEqual(["upload.started", "upload.failed"]);
		});

	test("an uncertain attempt then confirmed unusable storage keeps the uncertain count and makes no model POST", async () => {
		const run = await uploadRun("poyo", [
			{ status: 503, text: "busy" },
			receipt("poyo", 1, { mime_type: "image/jpeg" }),
		]);
		expect(run.edits).toBe(0);
		expect(run.job.file_phase).toBe("stored");
		expect(run.slots).toEqual([{ position: 1, outcome: "unusable", attempts: 2, uncertain: 1 }]);
	});
});

describe("attempt counts", () => {
	test("six sent attempts at most, then unknown, and the submission is never sent", async () => {
		const busy: Reply = { status: 503, text: "busy" };
		const run = await uploadRun(
			"toapis",
			Array.from({ length: 8 }, () => busy),
		);
		expect(run.posts).toHaveLength(6);
		expect(run.edits).toBe(0);
		expect(run.job.file_phase).toBe("upload-unknown");
		expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 6, uncertain: 6 }]);
		// 1, 2, 4, 8 and 16 s at the jitter floor.
		expect(run.slept).toEqual([1000, 2000, 4000, 8000, 16_000]);
		expect(run.events.map((event) => event.type)).toEqual([
			"upload.started",
			...Array.from({ length: 5 }, () => "upload.attempt.failed"),
			"upload.failed",
		]);
		expect(run.events.at(-1)?.attempt).toEqual({ n: 6, of: 6 });
	});

	test("a DNS failure is not sent, uses no retry and no window start, and keeps trying for 10 minutes", async () => {
		let lookups = 0;
		const run = await uploadRun("poyo", [], {
			dns: async () => {
				lookups++;
				throw new Error("ENOTFOUND");
			},
		});
		expect(run.posts).toHaveLength(0);
		expect(run.windowStarts).toEqual([]);
		expect(run.job.file_phase).toBe("unsent");
		expect(run.job.file_stop).toBe("destination");
		expect(run.slots).toEqual([{ position: 1, outcome: "unsent", attempts: 0, uncertain: 0 }]);
		// Backoff doubles to its 60 s cap until 10 minutes after the first try.
		expect(run.clock.now - start).toBeGreaterThanOrEqual(10 * 60_000);
		expect(run.clock.now - start).toBeLessThan(12 * 60_000);
		expect(lookups).toBeGreaterThan(6);
		const failures = run.events.filter((event) => event.type === "upload.attempt.failed");
		expect(
			failures.every((event) => event.attempt === null && event.detail?.sent === false),
		).toBeTrue();
		expect(run.events.at(-1)).toMatchObject({ type: "upload.failed", attempt: null });
	});

	test("an uncertain attempt followed by proven-unsent ones still ends unknown", async () => {
		const refused: Reply = { fail: "ECONNREFUSED", read: false };
		const run = await uploadRun("poyo", [
			{ status: 503, text: "busy" },
			...Array.from({ length: 40 }, () => refused),
		]);
		expect(run.job.file_phase).toBe("upload-unknown");
		expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 1, uncertain: 1 }]);
		expect(run.edits).toBe(0);
		// Only the first attempt counts toward "n of 6".
		const numbered = run.events.filter((event) => event.attempt).map((event) => event.attempt?.n);
		expect(new Set(numbered)).toEqual(new Set([1]));
	});
});
