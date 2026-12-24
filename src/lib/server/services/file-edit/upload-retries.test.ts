import { describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { gifForReview, gifMarker } from "../../../../../tests/fixtures/bria-gif";
import type { FilePhase } from "../../db/file-attempt";
import type { Installation } from "../../db/installation";
import { type RecordInput, redactEvent } from "../diagnostics/redaction";
import { summarizeJob } from "../jobs/summary";
import { withProviderSendLock } from "../queue/submit-gate";
import { throttleAfterCommit } from "../queue/submit-hold.fixture";
import { shutdownDrainMs, sleep } from "./upload-attempts";
import {
	fixtureKey,
	hostedUrl,
	jobId,
	type Reply,
	receipt,
	start,
	uploadRun,
} from "./upload-retries.fixture";

// SPEC-upload-activity §9 slice 3, through the dispatcher and the real upload transport.

/** What Jobs says about a run's job. */
const jobMessage = (run: Awaited<ReturnType<typeof uploadRun>>) =>
	summarizeJob(
		run.job,
		false,
		run.clock.now,
		null,
		run.slots.map(({ position, outcome }) => ({ position, outcome }) as never),
	).message ?? "";
/** A slot that sent an uncertain attempt never ends with a "was not sent" stop. */
const sentStop = (run: Awaited<ReturnType<typeof uploadRun>>) => {
	expect(run.job).toMatchObject({ file_stop: null, file_stop_slot: null });
	expect(jobMessage(run)).not.toMatch(/not sent|could not be verified|stopped before/);
};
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
			if (row.provider === "toapis")
				expect(run.posts.map(({ host }) => host)).toEqual(
					Array(row.answered + 1).fill("api.toapis.com"),
				);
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
		expect(run.events.at(-1)).toMatchObject({
			attempt: { n: 6, of: 6 },
			detail: { retriesUsed: 5 },
		});
	});

	const slotDuringBackoff = (db: Installation, position: number) =>
		db.use((tx) =>
			tx.get(sql`SELECT file_phase, outcome, attempts, uncertain
				FROM image_job JOIN file_slot ON image_job.id=file_slot.job_id
				WHERE image_job.id=${jobId} AND position=${position}`),
		);
	const waitingForFirstSend = {
		file_phase: "uploading",
		outcome: "retrying",
		attempts: 0,
		uncertain: 0,
	};

	test("DNS backoff for the second file is durable before its first send", async () => {
		let lookups = 0;
		const waits: unknown[] = [];
		const run = await uploadRun("toapis", [receipt("toapis"), receipt("toapis", 2)], {
			files: 2,
			dns: async () => {
				if (++lookups === 2) throw new Error("ENOTFOUND");
				return "93.184.216.34";
			},
			onSleep: async (db) => {
				waits.push(await slotDuringBackoff(db, 2));
			},
		});
		expect(waits).toEqual([waitingForFirstSend]);
		expect(run.slots[1]).toMatchObject({ outcome: "stored", attempts: 1, uncertain: 0 });
		expect(run.posts).toHaveLength(2);
		expect(run.edits).toBe(1);
	});

	test("a DNS failure is not sent and uses no window start; it is free for 10 minutes, then uses a retry", async () => {
		const lookups: number[] = [];
		let firstWait: unknown;
		const run = await uploadRun("poyo", [], {
			dns: async (clock) => {
				lookups.push(clock.now - start);
				throw new Error("ENOTFOUND");
			},
			onSleep: async (db) => {
				if (lookups.length === 1) firstWait = await slotDuringBackoff(db, 1);
			},
		});
		expect(firstWait).toEqual(waitingForFirstSend);
		expect(run.posts).toHaveLength(0);
		expect(run.windowStarts).toEqual([]);
		expect(run.job.file_phase).toBe("unsent");
		expect(run.job.file_stop).toBe("destination");
		expect(run.slots).toEqual([{ position: 1, outcome: "unsent", attempts: 0, uncertain: 0 }]);
		// Backoff doubles to its 60 s cap. The first try is no retry, and from 10 minutes after it
		// each failure uses one of the 5 retries, so the file stops after its fifth late one.
		expect(lookups.filter((at) => at >= 10 * 60_000)).toHaveLength(5);
		expect(lookups.filter((at) => at < 10 * 60_000).length).toBeGreaterThan(6);
		const failures = run.events.filter((event) => event.type === "upload.attempt.failed");
		expect(
			failures.every((event) => event.attempt === null && event.detail?.sent === false),
		).toBeTrue();
		expect(run.events.at(-1)).toMatchObject({
			type: "upload.failed",
			attempt: null,
			detail: { retriesUsed: 5 },
		});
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

describe("delays and holds", () => {
	const minute = 60_000;
	test("a Poyo.ai 429 holds max(60 s, a valid Retry-After): none or 10 s hold 60 s, 90 s holds 90 s", async () => {
		for (const [retryAfter, hold] of [
			[undefined, minute],
			["10", minute],
			["90", 90_000],
		] as const) {
			const run = await uploadRun("poyo", [
				{
					status: 429,
					body: { detail: "Rate limit exceeded: 10 per 1 minute" },
					headers: retryAfter ? { "retry-after": retryAfter } : {},
				},
				receipt("poyo"),
			]);
			expect(run.gate).toEqual({ upload_after: start + hold, submit_after: 0 });
			expect(run.slept).toEqual([hold]);
			expect(run.posts.map((post) => post.at - start)).toEqual([0, hold]);
			expect(run.job.file_phase).toBe("edit-unknown");
		}
	});

	test("a Poyo.ai 429 on the final attempt still holds the next job", async () => {
		const limited: Reply = { status: 429, body: { success: false, code: 429 } };
		const run = await uploadRun(
			"poyo",
			Array.from({ length: 6 }, () => limited),
		);
		expect(run.posts).toHaveLength(6);
		expect(run.job.file_phase).toBe("upload-unknown");
		expect(run.gate?.upload_after).toBe((run.posts.at(-1)?.at ?? 0) + minute);
		expect(run.gate?.submit_after).toBe(0);
	});

	test("Retry-After in both forms is honoured, and an invalid one counts as absent", async () => {
		const date = new Date(start + 30_000).toUTCString();
		for (const [value, wait] of [
			["45", 45_000],
			[date, 30_000],
			["soon", 1000],
			["0", 1000],
			[new Date(start - 1000).toUTCString(), 1000],
		] as const) {
			const run = await uploadRun("toapis", [
				{ status: 503, text: "busy", headers: { "retry-after": value } },
				receipt("toapis"),
			]);
			expect(run.slept).toEqual([wait]);
			expect(run.gate?.upload_after).toBe(wait > 1000 ? start + wait : 0);
			expect(run.edits).toBe(1);
		}
	});

	test("a Retry-After over 10 minutes stops the job and holds the next; holds cap at 1 hour", async () => {
		const over = await uploadRun("toapis", [
			{
				status: 429,
				body: { error: { code: "rate_limit_exceeded" } },
				headers: { "retry-after": "601" },
			},
			receipt("toapis"),
		]);
		expect(over.posts).toHaveLength(1);
		expect(over.edits).toBe(0);
		expect(over.job).toMatchObject({
			file_phase: "upload-unknown",
			file_stop: "cooldown",
			retry_at: start + 601_000,
		});
		expect(over.gate).toEqual({ upload_after: start + 601_000, submit_after: 0 });
		expect(over.events.at(-1)).toMatchObject({
			type: "upload.failed",
			detail: { reason: "throttled", retryAfterMs: 601_000 },
		});
		const capped = await uploadRun("poyo", [
			{ status: 503, text: "busy", headers: { "retry-after": "86400" } },
		]);
		expect(capped.gate?.upload_after).toBe(start + 60 * minute);
	});

	test("a valid receipt with a Retry-After over 10 minutes keeps its storage and stops before the model POST", async () => {
		const run = await uploadRun("toapis", [
			{ ...receipt("toapis"), headers: { "retry-after": "601" } },
		]);
		expect(run.posts).toHaveLength(1);
		expect(run.edits).toBe(0);
		expect(run.slots).toEqual([{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 }]);
		expect(run.job).toMatchObject({
			file_phase: "stored",
			file_stop: "cooldown",
			file_stop_slot: 1,
			retry_at: start + 601_000,
		});
		expect(run.gate).toEqual({ upload_after: start + 601_000, submit_after: 0 });
		expect(run.events.at(-1)).toMatchObject({
			type: "upload.succeeded",
			detail: { outcome: "stored", retryAfterMs: 601_000 },
		});
	});

	test("only a depleted ToAPIs bucket with a ten-digit reset holds", async () => {
		const reset = String(Math.floor(start / 1000) + 45);
		const run = await uploadRun("toapis", [
			{
				status: 429,
				body: { error: { code: "rate_limit_exceeded" } },
				headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset },
			},
			receipt("toapis"),
		]);
		expect(run.slept).toEqual([45_000]);
		expect(run.gate?.upload_after).toBe(start + 45_000);
	});
});

describe("the Poyo.ai window and cooldowns", () => {
	test("every sent attempt counts, and the wait happens outside the send lock", async () => {
		let lockFree = 0;
		const run = await uploadRun(
			"poyo",
			[
				{ status: 503, text: "busy" },
				{ status: 502, text: "busy" },
				{ status: 500, text: "busy" },
				receipt("poyo"),
			],
			{
				onSleep: async (db) => {
					await withProviderSendLock(db, "poyo", async () => {
						lockFree++;
					});
				},
			},
		);
		expect(lockFree).toBe(3);
		expect(run.windowStarts).toHaveLength(4);
		expect(run.slots[0]).toMatchObject({ attempts: 4, uncertain: 3 });
	});

	test("a wait of more than 30 s for the window still succeeds on a fresh pin", async () => {
		const run = await uploadRun("poyo", [receipt("poyo")], {
			setup: async (db) => {
				await db.use((tx) =>
					tx.run(sql`WITH RECURSIVE starts(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM starts WHERE i<10)
					INSERT INTO poyo_upload_start SELECT ${start} FROM starts`),
				);
			},
		});
		expect(run.slept).toEqual([60_000]);
		// The pin resolves only after the wait, so the 30-second connect bound starts fresh.
		expect(run.resolves).toBe(1);
		expect(run.posts).toEqual([{ at: start + 60_000, host: "api.poyo.ai" }]);
		expect(run.events.find((event) => event.type === "upload.waiting")?.detail).toMatchObject({
			wait: "window",
		});
		expect(run.edits).toBe(1);
	});

	test("an upload that meets a submit cooldown waits instead of stopping", async () => {
		const run = await uploadRun("toapis", [{ status: 503, text: "busy" }, receipt("toapis")], {
			onPost: async (n, clock, db) => {
				if (n === 1)
					await db.use((tx) =>
						tx.run(
							sql`UPDATE provider_gate SET submit_after=${clock.now + 20_000} WHERE provider='toapis'`,
						),
					);
			},
		});
		expect(run.slept).toEqual([20_000]);
		expect(run.posts.map((post) => post.at - start)).toEqual([0, 20_000]);
		expect(run.edits).toBe(1);
	});
});

describe("stops before a sleep", () => {
	test("an expired earlier receipt stops the job at once instead of sleeping", async () => {
		const expires = new Date(start + 500).toISOString();
		const run = await uploadRun(
			"poyo",
			[
				receipt("poyo", 1, { expires_at: expires }),
				{ status: 503, text: "busy" },
				receipt("poyo", 2),
			],
			{
				files: 2,
				onPost: (n, clock) => {
					if (n === 2) clock.now += 1000;
				},
			},
		);
		expect(run.slept).toEqual([]);
		expect(run.posts).toHaveLength(2);
		expect(run.edits).toBe(0);
		expect(run.job).toMatchObject({
			file_phase: "upload-unknown",
			file_stop: "expired-link",
			file_stop_slot: 1,
		});
		expect(run.slots.map((slot) => slot.outcome)).toEqual(["stored", "unknown"]);
		// The retrying file closes its own record, then the expired slot's event ends it.
		const failed = run.events.filter((event) => event.type === "upload.failed");
		expect(failed).toHaveLength(2);
		expect(failed[0]).toMatchObject({
			attempt: null,
			detail: { position: 2, files: 2, reason: "expired", outcome: "unknown" },
		});
		expect(run.events.at(-1)).toMatchObject({
			type: "upload.failed",
			attempt: null,
			detail: { position: 1, files: 2, reason: "expired" },
		});
	});

	test("a receipt that expires during the next file's lookup is named at the send boundary", async () => {
		let lookups = 0;
		const run = await uploadRun(
			"poyo",
			[
				receipt("poyo", 1, { expires_at: new Date(start + 5000).toISOString() }),
				receipt("poyo", 2),
			],
			{
				files: 2,
				dns: async (clock) => {
					if (++lookups === 2) clock.now += 10_000;
					return "93.184.216.34";
				},
			},
		);
		expect(lookups).toBe(2);
		expect(run.posts).toHaveLength(1);
		expect(run.edits).toBe(0);
		expect(run.job).toMatchObject({ file_stop: "expired-link", file_stop_slot: 1 });
		expect(run.events.filter((event) => event.type === "upload.failed")).toHaveLength(1);
		expect(run.events.at(-1)).toMatchObject({
			type: "upload.failed",
			attempt: null,
			detail: { position: 1, files: 2, reason: "expired" },
		});
	});

	for (const held of [false, true])
		test(`a gate read that crosses the 90-minute cap stops ${held ? "instead of sleeping on a hold" : "before the lookup"}`, async () => {
			let lookups = 0;
			const run = await uploadRun("toapis", [{ status: 503, text: "busy" }, receipt("toapis")], {
				// The first attempt answers just before the cap; the retry's gate read crosses it.
				onPost: (n, clock) => {
					if (n === 1) clock.now = start + 90 * 60_000 - 2000;
				},
				onWake: async (clock, db) => {
					clock.now += 1500;
					if (held)
						await db.use((tx) =>
							tx.run(
								sql`UPDATE provider_gate SET upload_after=${clock.now + 60_000} WHERE provider='toapis'`,
							),
						);
				},
				dns: async () => {
					lookups++;
					return "93.184.216.34";
				},
			});
			expect(run.clock.now).toBeGreaterThan(start + 90 * 60_000);
			expect(run.slept).toEqual([1000]);
			expect(lookups).toBe(1);
			expect(run.posts).toHaveLength(1);
			expect(run.edits).toBe(0);
			expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 1, uncertain: 1 }]);
			expect(run.events.at(-1)).toMatchObject({ type: "upload.failed", detail: { reason: "cap" } });
			sentStop(run);
		});

	test("the file's 90-minute cap stops the job before a sleep", async () => {
		const busy: Reply = { status: 503, text: "busy" };
		const run = await uploadRun("toapis", [busy, busy, busy, busy, busy, receipt("toapis")], {
			// Each attempt trickles for 25 minutes before its answer.
			onPost: (_n, clock) => {
				clock.now += 25 * 60_000;
			},
		});
		expect(run.posts).toHaveLength(4);
		expect(run.edits).toBe(0);
		expect(run.job.file_phase).toBe("upload-unknown");
		expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 4, uncertain: 4 }]);
		expect(run.events.at(-1)).toMatchObject({ type: "upload.failed", detail: { reason: "cap" } });
		sentStop(run);
	});

	test("a slow lookup that carries a retry past the 90-minute cap sends nothing more", async () => {
		let lookups = 0;
		const run = await uploadRun("toapis", [{ status: 503, text: "busy" }, receipt("toapis")], {
			// The first attempt answers just before the cap; the retry's lookup crosses it.
			onPost: (n, clock) => {
				if (n === 1) clock.now = start + 90 * 60_000 - 2000;
			},
			dns: async (clock) => {
				if (++lookups === 2) clock.now += 1500;
				return "93.184.216.34";
			},
		});
		expect(lookups).toBe(2);
		expect(run.clock.now).toBeGreaterThan(start + 90 * 60_000);
		expect(run.posts).toHaveLength(1);
		expect(run.edits).toBe(0);
		expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 1, uncertain: 1 }]);
		expect(run.job.file_phase).toBe("upload-unknown");
		expect(run.events.at(-1)).toMatchObject({ type: "upload.failed", detail: { reason: "cap" } });
	});

	test("a backoff that crosses 10 minutes still retries: the 90-minute cap stays the deadline", async () => {
		let lookups = 0;
		const run = await uploadRun("poyo", [{ fail: "ECONNREFUSED", read: false }, receipt("poyo")], {
			dns: async (clock) => {
				if (++lookups === 1) clock.now += 10 * 60_000 - 500;
				return "93.184.216.34";
			},
		});
		expect(run.clock.now).toBeGreaterThanOrEqual(start + 10 * 60_000);
		expect(run.posts).toHaveLength(1);
		expect(run.edits).toBe(1);
		expect(run.slots).toEqual([{ position: 1, outcome: "stored", attempts: 1, uncertain: 0 }]);
	});

	test("past 10 minutes, a not-sent failure uses one retry and an earlier uncertain attempt goes on", async () => {
		let lookups = 0;
		const run = await uploadRun(
			"poyo",
			[{ status: 503, text: "busy" }, { fail: "ECONNREFUSED", read: false }, receipt("poyo")],
			{
				dns: async (clock) => {
					if (++lookups === 2) clock.now = start + 10 * 60_000 - 500;
					return "93.184.216.34";
				},
			},
		);
		expect(run.posts).toHaveLength(2);
		expect(run.edits).toBe(1);
		expect(run.slots).toEqual([{ position: 1, outcome: "stored", attempts: 2, uncertain: 1 }]);
		expect(run.job.file_phase).toBe("edit-unknown");
	});

	test("past 10 minutes, not-sent failures use the file's remaining retries", async () => {
		const refused: Reply = { fail: "ECONNREFUSED", read: false };
		const run = await uploadRun(
			"poyo",
			[{ status: 503, text: "busy" }, ...Array.from({ length: 10 }, () => refused)],
			{
				onPost: (n, clock) => {
					if (n === 1) clock.now = start + 10 * 60_000;
				},
			},
		);
		// One sent attempt and five not-sent ones fill the 6.
		expect(run.resolves).toBe(6);
		expect(run.posts).toHaveLength(1);
		expect(run.edits).toBe(0);
		expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 1, uncertain: 1 }]);
		expect(run.job.file_phase).toBe("upload-unknown");
		expect(run.events.at(-1)).toMatchObject({
			type: "upload.failed",
			attempt: null,
			detail: { reason: "connect", sent: false, outcome: "unknown" },
		});
		sentStop(run);
	});

	test("a wait that would end at or past the 90-minute cap stops at once", async () => {
		const run = await uploadRun(
			"toapis",
			[{ status: 503, text: "busy", headers: { "retry-after": "300" } }, receipt("toapis")],
			{
				onPost: (n, clock) => {
					if (n === 1) clock.now = start + 90 * 60_000 - 120_000;
				},
			},
		);
		expect(run.slept).toEqual([]);
		expect(run.posts).toHaveLength(1);
		expect(run.edits).toBe(0);
		expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 1, uncertain: 1 }]);
		expect(run.events.at(-1)).toMatchObject({ type: "upload.failed", detail: { reason: "cap" } });
		sentStop(run);
	});

	test("a wait that would end at or past an earlier receipt's expiry stops at once", async () => {
		const run = await uploadRun(
			"poyo",
			[
				receipt("poyo", 1, { expires_at: new Date(start + 60_000).toISOString() }),
				{ status: 503, text: "busy", headers: { "retry-after": "120" } },
				receipt("poyo", 2),
			],
			{ files: 2 },
		);
		expect(run.slept).toEqual([]);
		expect(run.posts).toHaveLength(2);
		expect(run.edits).toBe(0);
		expect(run.job).toMatchObject({ file_stop: "expired-link", file_stop_slot: 1 });
		expect(run.slots.map((slot) => slot.outcome)).toEqual(["stored", "unknown"]);
		expect(run.events.at(-1)).toMatchObject({ detail: { position: 1, reason: "expired" } });
	});
});

describe("a receipt that expires before the submission", () => {
	const expiring = () => receipt("poyo", 1, { expires_at: new Date(start + 5000).toISOString() });

	test("a receipt expired on arrival fails before storage or the next upload", async () => {
		const run = await uploadRun("poyo", [expiring(), receipt("poyo", 2)], {
			files: 2,
			onPost: (n, clock) => {
				if (n === 1) clock.now += 5_000;
			},
		});
		expect(run.posts).toHaveLength(1);
		expect(run.edits).toBe(0);
		expect(run.slots[0]?.outcome).toBe("unusable");
		expect(run.job).toMatchObject({ file_stop: "expired-link", file_stop_slot: 1 });
		expect(run.events.map((event) => event.type).at(-1)).toBe("upload.failed");
		expect(run.events.at(-1)).toMatchObject({ detail: { position: 1, reason: "expired" } });
	});

	test("while the final file uploads, the expired slot's upload.failed ends the record", async () => {
		const run = await uploadRun("poyo", [expiring(), receipt("poyo", 2)], {
			files: 2,
			onPost: (n, clock) => {
				if (n === 2) clock.now += 10_000;
			},
		});
		expect(run.posts).toHaveLength(2);
		expect(run.edits).toBe(0);
		expect(run.job).toMatchObject({ file_stop: "expired-link", file_stop_slot: 1 });
		expect(run.slots.map((slot) => slot.outcome)).toEqual(["stored", "stored"]);
		expect(run.events.map((event) => event.type)).toEqual([
			"upload.started",
			"upload.succeeded",
			"upload.started",
			"upload.succeeded",
			"upload.failed",
		]);
		expect(run.events.at(-1)).toMatchObject({
			attempt: null,
			detail: { position: 1, files: 2, reason: "expired" },
		});
	});
});

describe("shutdown", () => {
	test("every wait wakes at once", async () => {
		const controller = new AbortController();
		const started = performance.now();
		const pending = sleep(60 * 60_000, controller.signal);
		controller.abort();
		await pending;
		await sleep(60 * 60_000, controller.signal);
		expect(performance.now() - started).toBeLessThan(1000);
	});

	test("shutdown during an attempt aborts the POST and settles upload-unknown within the drain bound", async () => {
		const controller = new AbortController();
		let aborted = 0;
		const run = await uploadRun("poyo", [receipt("poyo")], {
			shutdown: controller.signal,
			// Shutdown arrives once the body is on the wire, and the provider never answers.
			onPost: () => {
				aborted = performance.now();
				controller.abort();
				return new Promise<never>(() => {});
			},
		});
		expect(performance.now() - aborted).toBeLessThan(shutdownDrainMs);
		expect(run.posts).toHaveLength(1);
		expect(run.job).toMatchObject({ file_phase: "upload-unknown", state: "unknown" });
		expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 1, uncertain: 1 }]);
		expect(run.edits).toBe(0);
		expect(run.events.at(-1)).toMatchObject({
			type: "upload.failed",
			detail: { reason: "shutdown" },
		});
		sentStop(run);
	});

	test("after a sent attempt, a send-boundary refusal or an unsafe destination keeps the slot unknown", async () => {
		const controller = new AbortController();
		let lookups = 0;
		// The shutdown lands during the retry's lookup, after the last check between attempts.
		const refused = await uploadRun("toapis", [{ status: 503, text: "busy" }, receipt("toapis")], {
			shutdown: controller.signal,
			dns: async () => {
				if (++lookups === 2) controller.abort();
				return "93.184.216.34";
			},
		});
		let unsafeLookups = 0;
		const unsafe = await uploadRun("toapis", [{ status: 503, text: "busy" }, receipt("toapis")], {
			dns: async () => (++unsafeLookups === 2 ? "10.0.0.1" : "93.184.216.34"),
		});
		for (const [run, reason] of [
			[refused, "shutdown"],
			[unsafe, "policy"],
		] as const) {
			expect(run.posts).toHaveLength(1);
			expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 1, uncertain: 1 }]);
			expect(run.events.at(-1)).toMatchObject({ type: "upload.failed", detail: { reason } });
			sentStop(run);
		}
	});

	test("shutdown during a long hold sends no further POST and settles the slot by its uncertainty", async () => {
		const controller = new AbortController();
		const run = await uploadRun(
			"toapis",
			[{ status: 503, text: "busy", headers: { "retry-after": "300" } }, receipt("toapis")],
			{ shutdown: controller.signal, onSleep: async () => controller.abort() },
		);
		expect(run.slept).toEqual([300_000]);
		expect(run.posts).toHaveLength(1);
		expect(run.edits).toBe(0);
		expect(run.job).toMatchObject({ file_phase: "upload-unknown", state: "unknown" });
		expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 1, uncertain: 1 }]);
		expect(run.events.at(-1)).toMatchObject({
			type: "upload.failed",
			attempt: null,
			detail: { reason: "shutdown" },
		});
		sentStop(run);
	});
});

describe("failure records", () => {
	const context = { runtime: "runtime-fixture", now: start };
	const stored = (event: RecordInput | undefined) => {
		if (!event) throw new Error("No event");
		const result = redactEvent(event, context);
		// Every field is one the event type allows: nothing is dropped.
		expect(result.rejected).toBe(0);
		return result.event;
	};

	test.each(["none", "original"] as const)(
		"a GIF upload in %s mode withholds a link-free provider echo and keeps upload facts",
		async (transform) => {
			const { original, cleaned } = gifForReview();
			const bytes = transform === "original" ? original : cleaned;
			const run = await uploadRun(
				"poyo",
				[
					{
						status: 400,
						body: { success: false, code: 400, msg: gifMarker, error: { code: gifMarker } },
						headers: { "content-type": "application/json", "x-request-id": gifMarker },
					},
				],
				{ prepared: { profile: { mime: "image/gif", transform }, bytes } },
			);
			expect(run.posts).toHaveLength(1);
			expect(run.edits).toBe(0);
			const failed = run.events.at(-1);
			expect(stored(failed)).toMatchObject({
				type: "upload.failed",
				provider: "poyo",
				ids: { job: jobId, providerRequest: null },
				attempt: { n: 1, of: 6 },
				http: {
					method: "POST",
					endpoint: "https://api.poyo.ai/api/common/upload/stream",
					status: 400,
					ms: expect.any(Number),
				},
				detail: {
					position: 1,
					files: 1,
					mime: "image/gif",
					bytes: bytes.length,
					bytesRead: bytes.length,
					outcome: "rejected",
					reason: "validation",
					retriesUsed: 0,
					providerTextWithheld: true,
				},
				providerCode: null,
				excerpt: null,
			});
			expect(failed?.response).toEqual({ withhold: true });
		},
	);

	test("events fire as §6 lists and hold no key, hosted URL or provider-echoed secret", async () => {
		const echo = `Upload failed for ${fixtureKey} at ${hostedUrl(1)} and files.example.org`;
		const run = await uploadRun("poyo", [
			{
				status: 500,
				body: { success: false, code: 500, msg: echo },
				headers: { "cf-ray": "8f0c1b2a3d4e5f60-FRA" },
			},
			receipt("poyo", 1),
		]);
		expect(run.events.map((event) => event.type)).toEqual([
			"upload.started",
			"upload.attempt.failed",
			"upload.succeeded",
		]);
		for (const event of run.events) {
			const kept = stored(event);
			expect(kept).not.toBeNull();
			const text = JSON.stringify(kept);
			for (const marker of [fixtureKey, "hidden-1", "private-signature"])
				expect(text).not.toContain(marker);
		}
		const failed = stored(run.events[1]);
		expect(failed).toMatchObject({
			level: "warn",
			provider: "poyo",
			attempt: { n: 1, of: 6 },
			http: {
				method: "POST",
				endpoint: "https://api.poyo.ai/api/common/upload/stream",
				status: 500,
			},
			ids: { job: jobId, providerRequest: null },
			detail: { reason: "http-5xx", retryInMs: 1000, position: 1, mime: "image/png", bytes: 1 },
		});
		expect(failed?.detail.sent).toBeUndefined();
		// SPEC-upload-activity §6: a response that holds a link keeps no provider field or
		// header request ID.
		expect(failed?.excerpt).toBeNull();
		expect(failed?.providerCode).toBeNull();
		expect(failed?.detail.providerTextWithheld).toBe(true);
	});

	test("the current receipt's own URL is a known value, so a header ID echoing it is dropped", async () => {
		for (const provider of ["poyo", "toapis"] as const) {
			const reply = receipt(provider, 1, { mime_type: "image/jpeg" });
			const run = await uploadRun(provider, [
				{ ...reply, headers: { "x-request-id": "hidden-1-request" } },
			]);
			const failed = run.events.at(-1);
			expect(failed?.type).toBe("upload.failed");
			expect(failed?.sensitive?.urls).toContain(hostedUrl(1));
			const result = redactEvent(failed as RecordInput, context);
			expect(result.event?.ids.providerRequest).toBeNull();
			expect(JSON.stringify(result.event)).not.toContain("hidden-1");
		}
		// An unparseable URL field is skipped, not registered whole.
		const odd = receipt("poyo", 1, { mime_type: "image/jpeg", file_url: "not a url" });
		const run = await uploadRun("poyo", [odd]);
		expect(run.events.at(-1)?.sensitive?.urls).not.toContain("not a url");
	});

	test("after a response with a link, the file's later events withhold their provider fields too", async () => {
		// Attempt 1's 503 holds a link and is withheld; attempt 2's link-free 400 echoes its
		// signature in error.code and its request ID.
		const sig = "Zq81sigLONGECHO7741";
		const run = await uploadRun("poyo", [
			{
				status: 503,
				body: { success: false, msg: `busy, see https://cdn.example/u?sig=${sig}` },
				headers: { "x-request-id": "req_first" },
			},
			{
				status: 400,
				body: { success: false, code: 400, error: { code: sig, message: "invalid" } },
				headers: { "x-request-id": sig },
			},
		]);
		expect(run.events.map((event) => event.type)).toEqual([
			"upload.started",
			"upload.attempt.failed",
			"upload.failed",
		]);
		for (const event of run.events.slice(1)) {
			const kept = stored(event);
			expect(kept?.detail.providerTextWithheld).toBe(true);
			expect(kept?.excerpt).toBeNull();
			expect(kept?.providerCode).toBeNull();
			expect(kept?.ids.providerRequest).toBeNull();
			expect(JSON.stringify(kept)).not.toContain(sig);
		}
		// The 400 alone keeps its code and request ID.
		const alone = await uploadRun("poyo", [
			{
				status: 400,
				body: { success: false, code: 400, error: { code: sig, message: "invalid" } },
				headers: { "x-request-id": sig },
			},
		]);
		const kept = stored(alone.events.at(-1));
		expect(kept?.providerCode).toBe(sig);
		expect(kept?.ids.providerRequest).toEqual({ from: "x-request-id", id: sig });
	});

	test("a response quoting a query string, with or without its path, is withheld with its request ID", async () => {
		const value = "QsigVALUE8812";
		for (const quoted of [`/u?sig=${value}`, `?sig=${value}`, `/upload+a;b:c@d?${value}`]) {
			const run = await uploadRun("poyo", [
				{
					status: 400,
					body: { success: false, code: 400, msg: `bad link ${quoted}; got ${value}` },
					headers: { "x-request-id": value },
				},
			]);
			const kept = stored(run.events.at(-1));
			expect(kept?.type).toBe("upload.failed");
			expect(kept?.detail.providerTextWithheld).toBe(true);
			expect(kept?.excerpt).toBeNull();
			expect(kept?.ids.providerRequest).toBeNull();
			expect(JSON.stringify(kept)).not.toContain(value);
		}
		for (const msg of [
			"Invalid file: unsupported type",
			"size must be <= 30 MB",
			"rate limited, retry later",
		]) {
			const run = await uploadRun("poyo", [
				{
					status: 400,
					body: { success: false, code: 400, msg },
					headers: { "x-request-id": "req_01HCLEAN" },
				},
			]);
			const kept = stored(run.events.at(-1));
			expect(kept?.detail.providerTextWithheld).toBeUndefined();
			expect(kept?.excerpt?.msg).toBeDefined();
			expect(kept?.ids.providerRequest).toEqual({ from: "x-request-id", id: "req_01HCLEAN" });
		}
	});

	test("a response whose read fails is withheld with its request ID, and so are the file's later events", async () => {
		const sig = "Zq81sigCUTECHO7741";
		const text = JSON.stringify({
			success: false,
			msg: `busy, see https://cdn.example/u?sig=${sig}`,
		});
		const run = await uploadRun("poyo", [
			{ status: 503, text, cut: text.length, headers: { "x-request-id": sig } },
			{
				status: 400,
				body: { success: false, code: 400, msg: "bad file" },
				headers: { "x-request-id": "req_01HAFTER" },
			},
		]);
		expect(run.events.map((event) => event.type)).toEqual([
			"upload.started",
			"upload.attempt.failed",
			"upload.failed",
		]);
		for (const event of run.events.slice(1)) {
			const kept = stored(event);
			expect(kept?.detail.providerTextWithheld).toBe(true);
			expect(kept?.excerpt).toBeNull();
			expect(kept?.ids.providerRequest).toBeNull();
			expect(JSON.stringify(kept)).not.toContain(sig);
		}
	});

	test("a hold after an unsafe response withholds too, though it has no response", async () => {
		const run = await uploadRun(
			"poyo",
			[
				{
					status: 503,
					body: { success: false, msg: "busy, see https://cdn.example/u?sig=Zq81" },
					headers: { "x-request-id": "req_01HFIRST" },
				},
				receipt("poyo"),
			],
			{
				onPost: async (n, clock, db) => {
					if (n === 1)
						await db.use((tx) =>
							tx.run(
								sql`UPDATE provider_gate SET upload_after=${clock.now + 60_000} WHERE provider='poyo'`,
							),
						);
				},
			},
		);
		const waiting = run.events.find((event) => event.type === "upload.waiting");
		expect(waiting?.detail).toMatchObject({ wait: "hold" });
		const kept = stored(waiting);
		expect(kept?.detail.providerTextWithheld).toBe(true);
		expect(kept?.ids.providerRequest).toBeNull();
	});

	test("an expiry after the retry loop withholds for an unsafe file and not for a clean one", async () => {
		for (const [second, withheld] of [
			[{ fail: "ECONNREFUSED", read: false }, undefined],
			[
				{ status: 503, body: { success: false, msg: "busy, see https://cdn.example/u?sig=Zq81" } },
				true,
			],
		] as const) {
			const run = await uploadRun(
				"poyo",
				[
					receipt("poyo", 1, { expires_at: new Date(start + 500).toISOString() }),
					second,
					receipt("poyo", 2),
				],
				{ files: 2 },
			);
			const expired = (position: number) =>
				stored(
					run.events.find(
						(event) =>
							event.type === "upload.failed" &&
							event.detail?.position === position &&
							event.detail?.reason === "expired",
					),
				);
			// The expired slot's receipt held its link; its event comes from the dispatcher.
			expect(expired(1)?.detail.providerTextWithheld).toBe(true);
			expect(expired(1)?.ids.providerRequest).toBeNull();
			expect(expired(2)?.detail.providerTextWithheld).toBe(withheld);
			expect(expired(2)?.ids.providerRequest).toBeNull();
		}
	});

	test("an unusable or expired receipt's text is withheld, so its query value echoed apart is too", async () => {
		const echo = (extra: Record<string, unknown>) => {
			const reply = receipt("poyo", 1, extra);
			return { ...reply, body: { ...reply.body, msg: "Stored with token hidden-1" } };
		};
		for (const extra of [
			{ mime_type: "image/jpeg" },
			{ expires_at: new Date(Date.now() - 60_000).toISOString() },
		]) {
			const run = await uploadRun("poyo", [echo(extra)]);
			expect(run.slots[0]?.outcome).toBe("unusable");
			const failed = run.events.at(-1);
			expect(failed?.type).toBe("upload.failed");
			const kept = stored(failed);
			expect(kept?.detail.providerTextWithheld).toBe(true);
			const text = JSON.stringify(kept);
			for (const marker of ["hidden-1", "private-signature", "files.example.org"])
				expect(text).not.toContain(marker);
		}
	});

	test("a provider URL field with an isolated surrogate still records its failure", async () => {
		const reply = receipt("poyo", 1, {
			mime_type: "image/jpeg",
			file_url: "https://files.example.org/hosted/upload-1?sig=lone-\uD800-surrogate-1",
		});
		const run = await uploadRun("poyo", [reply]);
		const failed = run.events.at(-1);
		expect(failed?.type).toBe("upload.failed");
		const kept = stored(failed);
		expect(kept).toMatchObject({ type: "upload.failed", detail: { outcome: "unusable" } });
		// The receipt holds a link, so none of its fields reaches the event.
		expect(kept?.excerpt).toBeNull();
		expect(kept?.detail.providerTextWithheld).toBe(true);
		expect(JSON.stringify(kept)).not.toContain("files.example.org");
	});

	test("a between-attempts expiry stop names its file, not a never-sent attempt", async () => {
		const run = await uploadRun(
			"poyo",
			[
				receipt("poyo", 1, { expires_at: new Date(start + 500).toISOString() }),
				{ fail: "ECONNREFUSED", read: false },
				receipt("poyo", 2),
			],
			{ files: 2 },
		);
		const own = run.events.find(
			(event) => event.type === "upload.failed" && event.detail?.position === 2,
		);
		expect(own?.detail).toMatchObject({ reason: "expired" });
		expect(own?.detail?.sent).toBeUndefined();
		expect(stored(own)?.summary).toBe(
			"File in slot 2 · image/png · 1 bytes · expired · upload stopped",
		);
	});

	test("a terminal event reports the retries its file used, late not-sent failures included", async () => {
		let lookups = 0;
		const run = await uploadRun(
			"poyo",
			[{ status: 503, text: "busy" }, { fail: "ECONNREFUSED", read: false }, receipt("poyo")],
			{
				dns: async (clock) => {
					if (++lookups === 2) clock.now = start + 10 * 60_000;
					return "93.184.216.34";
				},
			},
		);
		const succeeded = run.events.find((event) => event.type === "upload.succeeded");
		expect(stored(succeeded)?.detail).toMatchObject({ retriesUsed: 2 });
		// Retries are counted on terminal events only.
		for (const event of run.events.filter((event) => event.type === "upload.attempt.failed"))
			expect(event.detail?.retriesUsed).toBeUndefined();
		const clean = await uploadRun("poyo", [receipt("poyo")]);
		expect(clean.events.at(-1)?.detail).toMatchObject({ retriesUsed: 0 });
	});

	test("a file with only not-sent failures counts each late one as a retry", async () => {
		let lookups = 0;
		// A free failure, two past 10 minutes, then an unsafe address stops the file unsent.
		const run = await uploadRun("poyo", [], {
			dns: async (clock) => {
				if (++lookups === 2) clock.now = start + 10 * 60_000;
				if (lookups === 4) return "10.0.0.1";
				throw new Error("ENOTFOUND");
			},
		});
		expect(run.posts).toHaveLength(0);
		expect(run.job.file_stop).toBe("destination");
		const failed = run.events.at(-1);
		expect(failed).toMatchObject({ type: "upload.failed", detail: { reason: "policy" } });
		expect(stored(failed)?.detail).toMatchObject({ retriesUsed: 2 });
	});

	test("past 10 minutes, not-sent failures after a sent attempt end the file unknown, not unreached", async () => {
		let lookups = 0;
		const refused: Reply = { fail: "ECONNREFUSED", read: false };
		const run = await uploadRun(
			"poyo",
			[{ status: 503, text: "busy" }, ...Array.from({ length: 5 }, () => refused)],
			{
				dns: async (clock) => {
					if (++lookups === 2) clock.now = start + 10 * 60_000;
					return "93.184.216.34";
				},
			},
		);
		expect(run.posts).toHaveLength(1);
		expect(run.slots).toEqual([{ position: 1, outcome: "unknown", attempts: 1, uncertain: 1 }]);
		const failed = run.events.at(-1);
		expect(failed).toMatchObject({ type: "upload.failed", detail: { sent: false } });
		expect(stored(failed)?.detail).toMatchObject({ retriesUsed: 5 });
		sentStop(run);
	});

	test("an expired receipt's later event carries no retry count: its file's loop ended", async () => {
		const run = await uploadRun(
			"poyo",
			[
				receipt("poyo", 1, { expires_at: new Date(start + 500).toISOString() }),
				{ fail: "ECONNREFUSED", read: false },
				receipt("poyo", 2),
			],
			{ files: 2 },
		);
		const succeeded = run.events.find((event) => event.type === "upload.succeeded");
		expect(succeeded?.detail).toMatchObject({ position: 1, retriesUsed: 0 });
		const expiry = run.events.at(-1);
		expect(expiry).toMatchObject({ type: "upload.failed", detail: { position: 1 } });
		expect(expiry?.detail?.retriesUsed).toBeUndefined();
	});

	test("a rejection without a link keeps its text", async () => {
		const run = await uploadRun("poyo", [
			{
				status: 400,
				body: {
					success: false,
					code: 400,
					msg: "Invalid file: unsupported type; the file and its data are unchanged; data: a // b",
				},
			},
		]);
		const failed = stored(run.events.at(-1));
		expect(failed?.detail).toMatchObject({ outcome: "rejected" });
		expect(failed?.detail.providerTextWithheld).toBeUndefined();
		// The shared pattern pass still reads `file:`, `data:` and `//` as link starts.
		expect(JSON.stringify(failed)).toContain("the file and its data are unchanged");
	});

	test("a later file's failure hides an earlier receipt's host and path", async () => {
		const echo = `Already stored files.example.org /hosted/upload-1-private-signature-abcdef012345 for ${fixtureKey}`;
		const run = await uploadRun(
			"toapis",
			[
				receipt("toapis", 1),
				{ status: 503, body: { success: false, message: echo } },
				receipt("toapis", 2),
			],
			{ files: 2 },
		);
		const failed = stored(run.events.find((event) => event.type === "upload.attempt.failed"));
		const text = JSON.stringify(failed);
		for (const marker of [fixtureKey, "files.example.org", "private-signature"])
			expect(text).not.toContain(marker);
		expect(failed?.detail).toMatchObject({ position: 2, files: 2 });
	});

	test("ids.providerRequest: a ToAPIs x-request-id, none at all, and none with an interrupted body", async () => {
		const cases: [Reply, unknown][] = [
			[
				{ status: 503, text: "busy", headers: { "x-request-id": "req_01HZXK4T9V7Q" } },
				{ from: "x-request-id", id: "req_01HZXK4T9V7Q" },
			],
			[{ status: 503, text: "busy" }, null],
			[
				// An incomplete read may have held a link: its header request ID is withheld too.
				{ ...receipt("toapis", 9), cut: true, headers: { "x-request-id": "req_cut_01HZXK" } },
				null,
			],
		];
		for (const [reply, expected] of cases) {
			const run = await uploadRun("toapis", [reply, receipt("toapis")]);
			const failed = run.events.find((event) => event.type === "upload.attempt.failed");
			expect(stored(failed)?.ids.providerRequest).toEqual(expected as never);
		}
	});

	test("waits and terminal failures are recorded", async () => {
		const run = await uploadRun(
			"poyo",
			[{ status: 400, body: { success: false, code: 400, msg: "bad file" } }],
			{
				setup: async (db) => {
					await db.use((tx) =>
						tx.run(
							sql`UPDATE provider_gate SET upload_after=${start + 5000} WHERE provider='poyo'`,
						),
					);
				},
			},
		);
		expect(run.events.map((event) => event.type)).toEqual([
			"upload.waiting",
			"upload.started",
			"upload.failed",
		]);
		expect(stored(run.events[0])).toMatchObject({
			level: "info",
			detail: { wait: "hold", retryInMs: 5000 },
		});
		expect(stored(run.events[2])).toMatchObject({
			level: "error",
			detail: { reason: "validation", outcome: "rejected" },
		});
	});
});

describe("wallet", () => {
	const refused = async () => ({ kind: "rejected", reason: "validation" }) as const;
	test("an uncertain attempt then success keeps uncertain = 1 and withholds the job's own comparison", async () => {
		const run = await uploadRun("poyo", [{ status: 503, text: "busy" }, receipt("poyo")], {
			edit: refused,
		});
		expect(run.slots).toEqual([{ position: 1, outcome: "stored", attempts: 2, uncertain: 1 }]);
		expect(run.job).toMatchObject({
			file_phase: "edit-recorded",
			state: "rejected",
			wallet_open: 0,
			wallet_before: "10",
			wallet_after: null,
			uncertain_from: start,
			uncertain_until: start + 10 * 60_000,
		});
		// Only the starting balance was read.
		expect(run.balances).toBe(1);
		// Without an uncertain attempt the same ending takes its bounded after-read.
		const clean = await uploadRun("poyo", [receipt("poyo")], { edit: refused });
		expect(clean.job).toMatchObject({ wallet_after: "8", uncertain_from: null });
		expect(clean.balances).toBe(2);
	});
});

test("a cooldown after commit withdraws the upload start and pins again after waiting", async () => {
	const until = start + 30_000;
	const run = await uploadRun("poyo", [receipt("poyo")], {
		async setup(db) {
			await throttleAfterCommit(
				db,
				"poyo",
				sql`SELECT 1 FROM file_slot WHERE outcome='uploading'`,
				until,
			);
		},
	});
	expect(run.slept).toEqual([30_000]);
	expect(run.resolves).toBe(2);
	expect(run.posts.map((post) => post.at)).toEqual([until]);
	expect(run.slots).toMatchObject([{ outcome: "stored", attempts: 1, uncertain: 0 }]);
	expect(run.windowStarts).toEqual([{ started: until }]);
});
