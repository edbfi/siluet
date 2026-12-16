import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { h3MaxShape } from "../../../../../tests/fixtures/video/real-clips";
import { galleryStagingStore } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { saveEnd } from "../../db/set-retry";
import { createAutoSave } from "../gallery/auto-save";
import { delivery, now, openDelivery } from "../gallery/original-delivery.fixture";
import { originalStorage } from "../gallery/original-storage";
import { day, handoff } from "../gallery/seedream-save.fixture";
import { videoInput, videoQueue } from "../gallery/single-delivery.fixture";
import { createJobTracking, type ResultDelivery } from "./tracking";

const clip = { file_type: "video", file_url: delivery.url };
async function tracking() {
	const f = await openDelivery();
	const { calls } = f;
	const queue = await videoQueue(f, undefined, undefined, undefined, true);
	const input = videoInput();
	const { token } = await queue.review("owner", input);
	const id = token.split(".")[0];
	await queue.submit("owner", { ...input, token, acceptTerms: true });
	await f.complete(id);
	const change = (fields: ReturnType<typeof sql>) =>
		f.db.use((tx) => tx.run(sql`UPDATE image_job SET ${fields} WHERE id=${id}`));
	await change(
		sql`state='waiting',save_due=NULL,wallet_open=1,wallet_before='100',wallet_before_at=${now}`,
	);
	calls.length = 0;
	const links: (ResultDelivery | null)[] = [];
	const state = { time: now + 2000, files: [clip] as unknown };
	const connect = () =>
		createJobTracking(f.db, providerStore(f.db), {
			now: () => state.time,
			random: () => 0,
			scheduleRead: () => () => {},
			onDelivery: (job, link) => {
				links.push(link);
				f.worker?.deliver(job, link);
			},
			fetch: async (url) => {
				const phase = url.endsWith("/balance") ? "balance" : "status";
				calls.push(phase);
				await f.interrupt?.(phase);
				return Response.json({
					code: 200,
					data:
						phase === "balance"
							? { credits_amount: 20 }
							: { task_id: "task", status: "finished", credits_amount: 80, files: state.files },
				});
			},
		});
	let jobs = connect();
	return {
		f,
		get db() {
			return f.db;
		},
		id,
		state,
		get jobs() {
			return jobs;
		},
		async restart() {
			await jobs.close();
			await f.restart();
			links.length = 0;
			jobs = connect();
		},
		links,
		calls,
		change,
		get: () => imageJobStore(f.db).get(id),
		async [Symbol.asyncDispose]() {
			await jobs.close();
			await f[Symbol.asyncDispose]();
		},
	};
}

test("first H3 completion enqueues, fixes link cutoff, and keeps Refresh status-only after expiry", async () => {
	await using s = await tracking();
	await Promise.all([s.jobs.refresh(s.id), s.jobs.refresh(s.id)]);
	const first = s.state.time;
	expect(s.calls).toEqual(["status", "balance"]);
	expect(s.links).toEqual([handoff(s.id, first)]);
	expect(await s.get()).toMatchObject({
		state: "completed",
		save_due: first,
		wallet_open: 0,
		wallet_after: "20",
		save_outcome: JSON.stringify({ retryUntil: first + day }),
	});
	expect(await galleryStagingStore(s.db).charges()).toMatchObject([
		{ job_id: s.id, attempt: null, bytes: 0 },
	]);
	expect(JSON.stringify(await s.get())).not.toContain(clip.file_url);
	s.state.time += 5000;
	s.state.files = [{ ...clip, file_url: "https://cdn.example.net/replacement" }];
	await s.jobs.refresh(s.id);
	expect(s.links).toHaveLength(1);
	expect((await s.get())?.save_outcome).toBe(JSON.stringify({ retryUntil: first + day }));
	await s.change(sql`expires_at=${now + 4 * day}`);
	expect(await s.db.use((tx) => tx.get(sql`SELECT ${saveEnd} AS deadline FROM image_job`))).toEqual(
		{ deadline: now + 3 * day },
	);
	s.state.time = now + 3 * day;
	await s.jobs.refresh(s.id);
	expect(s.links).toHaveLength(1);
	expect(s.calls).toEqual(["status", "balance", "status", "status"]);
	expect((await s.jobs.list())[0]).toMatchObject({
		library: "expired",
		retryable: false,
		canRefresh: true,
		expiresAt: s.state.time,
		message: "The time to retrieve this video has passed.",
	});
});

test.each([
	["missing", undefined, "failed"],
	["empty", [], "failed"],
	["type", [{ file_url: delivery.url }], "failed"],
	["link", [{ ...clip, file_url: "https://127.0.0.1/video" }], "failed"],
	["wrong", [{ ...clip, file_type: "image" }], "unsupported"],
	["entry", [null], "unsupported"],
	["list", clip, "unsupported"],
	["multiple", [clip, clip], "unsupported"],
] as const)("H3 raw result classification keeps billing (%s)", async (_, files, hold) => {
	await using s = await tracking();
	s.state.files = files;
	await s.jobs.refresh(s.id);
	expect(s.links).toBeEmpty();
	expect(await s.get()).toMatchObject({
		state: "completed",
		save_due: null,
		save_hold: hold,
		billing: JSON.stringify({ status: "reported", credits: "80" }),
	});
	expect((await s.jobs.list())[0]?.retryable).toBe(hold === "failed");
});

test.each(["failed", "removed"])(
	"matching Jobs Refresh restores the download action after a conflict on %s media",
	async (hold) => {
		await using s = await tracking();
		await s.jobs.refresh(s.id);
		await s.change(sql`save_hold=${hold},save_due=NULL`);
		const before = await s.get();
		expect((await s.jobs.list())[0]?.retryable).toBeTrue();
		s.state.files = conflict;
		s.state.time += 5000;
		await s.jobs.refresh(s.id, "status");
		expect((await s.jobs.list())[0]?.retryable).toBeFalse();
		s.state.files = [clip];
		s.state.time += 5000;
		await s.jobs.refresh(s.id, "status");
		expect((await s.jobs.list())[0]).toMatchObject({ library: hold, retryable: true });
		expect(await s.get()).toMatchObject({
			save_hold: hold,
			save_due: null,
			save_outcome: before?.save_outcome,
			save_tries: 0,
			pause_reason: null,
		});
		expect(s.links).toHaveLength(1);
	},
);

test("Jobs Refresh keeps Save intact for malformed H3 media but revokes a broken claim", async () => {
	await using s = await tracking();
	await s.jobs.refresh(s.id);
	const due = s.state.time;
	s.state.time += 5000;
	s.state.files = [clip, clip];
	await s.jobs.refresh(s.id, "status");
	expect(await s.get()).toMatchObject({ save_hold: null, pause_reason: null, save_due: due });
	s.state.time += 5000;
	await s.change(sql`binding='plain',save_attempt='writer',save_claimed_at=1`);
	const before = s.calls.length;
	await s.jobs.refresh(s.id, "status");
	expect(s.calls).toHaveLength(before);
	expect(await s.get()).toMatchObject({
		pause_reason: "held-contract",
		save_attempt: null,
		save_claimed_at: null,
	});
});

test.each(["stripped", "file", "attempt", "status", "wallet", "reservation"])(
	"a changed H3 claim cannot authorize provider evidence (%s)",
	async (phase) => {
		await using s = await tracking();
		if (phase === "stripped")
			await s.change(sql`binding='plain',contract=NULL,video_terms=NULL,save_seconds=NULL`);
		if (phase === "file") await s.change(sql`file_stop='cancelled'`);
		if (phase === "attempt") await s.change(sql`attempt=1`);
		s.f.interrupt = async (at) => {
			if (at === "status" && phase === "status") await s.change(sql`video_terms='[]'`);
			if (at === "balance" && phase === "wallet") await s.change(sql`task_id='other'`);
			if (at === "balance" && phase === "reservation")
				await s.change(sql`wallet_finish_by=wallet_finish_by+1`);
		};
		await s.jobs.refresh(s.id);
		const closing = phase === "wallet" || phase === "reservation";
		expect(s.calls).toEqual(closing ? ["status", "balance"] : phase === "status" ? ["status"] : []);
		expect(await s.get()).toMatchObject({
			state: closing ? "completed" : "waiting",
			wallet_after: null,
			wallet_open: phase === "wallet" ? 0 : 1,
		});
	},
);

const conflict = [{ ...clip, task_id: "different" }];
const replacement = [{ ...clip, file_url: "https://cdn.example.net/replacement" }];

function startSave(
	s: Awaited<ReturnType<typeof tracking>>,
	interrupt?: (phase: string) => Promise<Response | undefined>,
) {
	const { f, jobs, state, calls } = s;
	const worker = createAutoSave(f.db, {
		now: () => state.time,
		readability: providerStore(f.db).jobReadability,
		readForSave: jobs.readForSave,
		transport: {
			resolve: async () => {
				calls.push("dns");
				await interrupt?.("dns");
				return "93.184.216.34";
			},
			request: async (url) => {
				calls.push(url.pathname);
				return (await interrupt?.("request")) ?? new Response(h3MaxShape());
			},
		},
	});
	f.worker = worker;
	if (s.links[0]) worker.deliver(s.id, s.links[0]);
	worker.start();
	return worker;
}

test.each(["dns", "redirect", "redirect dns", "commit", "failed body"])(
	"H3 conflict at %s pauses Save without a try and resumes with the cached link",
	async (phase) => {
		await using s = await tracking();
		const { id, state, calls, jobs } = s;
		await jobs.refresh(id);
		const first = state.time;
		calls.length = 0;
		const worker = startSave(s, async (at) => {
			if (state.files === conflict || state.files === replacement) return;
			const redirect = phase.startsWith("redirect");
			if (at === "request" && phase === "redirect dns")
				return Response.redirect("https://cdn.example.net/redirect");
			if (at === "dns" && phase !== "dns" && !(phase === "redirect dns" && calls.length === 3))
				return;
			state.time += 5000;
			state.files = conflict;
			await jobs.refresh(id, "status");
			if (redirect) return Response.redirect("https://cdn.example.net/redirect");
			if (phase === "failed body") return new Response(null);
		});
		await worker.idle();
		expect((await s.get())?.pause_reason).toBe("unknown-status");
		expect(calls).toEqual([
			"dns",
			...(phase === "dns" ? [] : ["/image"]),
			...(phase === "redirect dns" ? ["dns"] : []),
			"status",
		]);
		expect(await originalStorage(s.db).get(id, 1)).toBeNull();
		expect(await galleryStagingStore(s.db).charged()).toBeEmpty();
		expect(await s.get()).toMatchObject({
			save_attempt: null,
			save_tries: 0,
			save_hold: null,
			save_due: first,
			save_outcome: JSON.stringify({ retryUntil: first + day }),
		});
		calls.length = 0;
		state.time += 5000;
		state.files = replacement;
		await jobs.refresh(id);
		await worker.idle();
		expect(calls).toEqual(["status", "dns", "/image"]);
		expect((await originalStorage(s.db).get(id, 1))?.classification).toBe("verified");
	},
);

test.each(["live", "stale", "expired"])(
	"H3 Refresh after a paused restart preserves the first link cutoff (%s)",
	async (age) => {
		await using s = await tracking();
		const { id, state, calls } = s;
		await s.jobs.refresh(id);
		const first = state.time;
		state.time += 5000;
		state.files = conflict;
		await s.jobs.refresh(id);
		expect((await s.get())?.pause_reason).toBe("unknown-status");
		await s.restart();
		calls.length = 0;
		const worker = startSave(s);
		await worker.idle();
		state.time =
			age === "expired" ? now + 3 * day : age === "stale" ? first + day : state.time + 5000;
		state.files = replacement;
		await s.jobs.refresh(id);
		await worker.idle();
		expect(s.links).toEqual([null]);
		expect(calls).toEqual(["status"]);
		if (age !== "live") {
			expect(await s.get()).toMatchObject({
				save_due: null,
				save_hold: age === "stale" ? "failed" : null,
				save_tries: 0,
			});
			expect((await s.jobs.list())[0]?.retryable).toBe(age === "stale");
			return;
		}
		expect(await s.get()).toMatchObject({
			save_hold: null,
			save_tries: 0,
			save_outcome: JSON.stringify({ retryUntil: first + day }),
		});
		state.time += 5000;
		state.files = [{ ...clip, file_url: "https://cdn.example.net/recovery" }];
		worker.recheck();
		await worker.idle();
		expect(calls).toEqual(["status", "status", "dns", "/recovery"]);
		expect((await originalStorage(s.db).get(id, 1))?.classification).toBe("verified");
	},
);

test("H3 Refresh sharing a pending Save cannot replace the first URL", async () => {
	await using s = await tracking();
	await s.jobs.refresh(s.id);
	s.state.time += 5000;
	s.state.files = replacement;
	await s.change(sql`save_attempt='attempt'`);
	const [, read] = await Promise.all([s.jobs.refresh(s.id), s.jobs.readForSave(s.id, "attempt")]);
	expect(read).toEqual({ kind: "cooldown", until: s.state.time + 2000 });
	expect(s.calls).toEqual(["status", "balance", "status"]);
});

test("H3 Refresh can supply the first approved link after a linkless pause", async () => {
	await using s = await tracking();
	await s.change(sql`state='completed',save_due=${now},save_attempt='attempt',wallet_open=0`);
	s.state.files = conflict;
	expect(await s.jobs.readForSave(s.id, "attempt")).toEqual({
		kind: "paused",
		note: "unknown-status",
	});
	expect(await s.get()).toMatchObject({ pause_reason: "unknown-status", save_outcome: null });
	s.state.time += 5000;
	s.state.files = [clip];
	await s.jobs.refresh(s.id);
	expect(s.links).toEqual([handoff(s.id, s.state.time)]);
});

test.each(["completion", "recovery"])(
	"H3 resume during DNS keeps staging and the same %s URL",
	async (source) => {
		await using s = await tracking();
		const { id, state, calls, jobs } = s;
		if (source === "recovery") {
			// D9 can establish the first cutoff after the worker claims the job.
			await s.change(sql`state='completed',save_due=${now},wallet_open=0`);
		} else await jobs.refresh(id);
		calls.length = 0;
		let charged = false;
		const worker = startSave(s, async (phase) => {
			if (phase !== "dns" || state.files === replacement) return;
			state.time += 5000;
			state.files = conflict;
			await jobs.refresh(id, "status");
			state.time += 5000;
			state.files = replacement;
			expect(await jobs.refreshPausedSave(id)).toBe(true);
			charged = (await galleryStagingStore(s.db).charged()).some((row) => row.job_id === id);
		});
		await worker.idle();
		expect(charged).toBe(true);
		expect(calls).toEqual([
			...(source === "recovery" ? ["status"] : []),
			"dns",
			"status",
			"status",
			"dns",
			"/image",
		]);
		expect(await s.get()).toMatchObject({ save_tries: 0, save_due: null, save_hold: null });
		expect((await originalStorage(s.db).get(id, 1))?.classification).toBe("verified");
	},
);

async function retryPausedSave(s: Awaited<ReturnType<typeof tracking>>, retryAt?: number) {
	const { id, jobs, state } = s;
	state.time += 5000;
	state.files = conflict;
	await jobs.refresh(id);
	state.time += 5000;
	state.files = [];
	await jobs.refresh(id);
	expect((await s.get())?.save_hold).toBe("failed");
	const resumed = state.time;
	// A clock adjustment can give two intents the same phase timestamp.
	state.time = retryAt ?? resumed;
	expect(await s.f.worker?.retry(id)).toBe(true);
	state.time = resumed + 5000;
}

test.each(["live", "stale", "same millisecond", "recovery"])(
	"H3 Retry during DNS cannot inherit the interrupted URL (%s)",
	async (scenario) => {
		await using s = await tracking();
		const { id, state, calls } = s;
		await s.jobs.refresh(id);
		const first = state.time;
		if (scenario === "recovery") {
			await s.restart();
			state.time += 5000;
		}
		calls.length = 0;
		const dns = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const worker = startSave(s, async (phase) => {
			if (phase !== "dns") return;
			dns.resolve();
			await release.promise;
		});
		try {
			await dns.promise;
			expect(calls).toEqual(scenario === "recovery" ? ["status", "dns"] : ["dns"]);
			await retryPausedSave(s, scenario === "live" || scenario === "stale" ? undefined : first);
			state.files = replacement;
			await s.jobs.refresh(id);
			expect((await s.get())?.save_outcome).toBe(JSON.stringify({ retryUntil: state.time + day }));
			expect(await galleryStagingStore(s.db).charged()).toHaveLength(1);
			calls.length = 0;
			state.time = scenario === "stale" ? first + day : state.time + 5000;
			state.files = [{ ...clip, file_url: "https://cdn.example.net/retry" }];
		} finally {
			release.resolve();
		}
		await worker.idle();
		expect(await s.get()).toMatchObject({ save_tries: 0, save_due: null, save_hold: null });
		expect(calls).toEqual(["status", "dns", "/retry"]);
		expect((await originalStorage(s.db).get(id, 1))?.classification).toBe("verified");
	},
);

test("late H3 cleanup preserves the handoff that resumed Retry", async () => {
	await using s = await tracking();
	const { id, state, calls, jobs } = s;
	await jobs.refresh(id);
	calls.length = 0;
	const unlink = fs.rm;
	const bytes = h3MaxShape();
	const worker = startSave(s, async (phase) => {
		if (phase === "request" && state.files !== replacement)
			return new Response(bytes, {
				headers: { "content-length": String(bytes.length + 1) },
			});
	});
	{
		using _busy = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (String(path).endsWith(".part")) throw new Error("busy");
			return unlink(path, options);
		});
		await worker.idle();
		expect(await galleryStagingStore(s.db).charged()).toHaveLength(1);
		await retryPausedSave(s);
		state.files = conflict;
		await jobs.refresh(id);
		state.time += 5000;
		state.files = replacement;
		await jobs.refresh(id);
		await worker.idle();
		expect(s.links.at(-1)).toMatchObject({ url: replacement[0].file_url });
		calls.length = 0;
	}
	state.time += 5000;
	worker.recheck();
	await worker.idle();
	expect(calls).toEqual(["dns", "/replacement"]);
	expect((await originalStorage(s.db).get(id, 1))?.classification).toBe("verified");
});

test("Retry download does not report a resumed H3 Save when recovery has no link", async () => {
	await using s = await tracking();
	await s.jobs.refresh(s.id);
	s.state.files = conflict;
	s.state.time += 5000;
	await s.jobs.refresh(s.id, "status");
	expect((await s.get())?.pause_reason).toBe("unknown-status");
	await s.restart();
	s.state.time += 5000;
	s.state.files = [];
	expect(await s.jobs.refreshPausedSave(s.id)).toBeFalse();
	expect(await s.get()).toMatchObject({ save_hold: "failed", save_due: null, save_tries: 0 });
});

test("H3 Retry download after a paused restart makes one status read", async () => {
	await using s = await tracking();
	const { id, state, calls } = s;
	await s.jobs.refresh(id);
	state.time += 5000;
	state.files = conflict;
	await s.jobs.refresh(id, "status");
	expect((await s.get())?.pause_reason).toBe("unknown-status");
	await s.restart();
	calls.length = 0;
	const worker = startSave(s);
	await worker.idle();
	state.time += 5000;
	state.files = replacement;
	expect(await worker.retry(id)).toBeFalse();
	expect(await s.jobs.refreshPausedSave(id)).toBeTrue();
	await worker.idle();
	state.time += 5000;
	state.files = [{ ...clip, file_url: "https://cdn.example.net/recovery" }];
	worker.recheck();
	await worker.idle();
	expect(calls).toEqual(["status", "dns", "/replacement"]);
	expect((await originalStorage(s.db).get(id, 1))?.classification).toBe("verified");
});

test("H3 Retry during a recovered transfer keeps the original URL through failed cleanup", async () => {
	await using s = await tracking();
	const { id, state, calls } = s;
	await s.jobs.refresh(id);
	const first = state.time;
	await s.restart();
	state.time += 5000;
	calls.length = 0;
	const unlink = fs.rm;
	const worker = startSave(s, async (phase) => {
		if (phase !== "request" || state.files === replacement) return;
		state.time += 5000;
		state.files = conflict;
		await s.jobs.refresh(id, "status");
		state.time += 5000;
		state.files = replacement;
		await s.jobs.refreshPausedSave(id);
		const bytes = h3MaxShape();
		return new Response(bytes, { headers: { "content-length": String(bytes.length + 1) } });
	});
	{
		using _busy = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (String(path).endsWith(".part")) throw new Error("busy");
			return unlink(path, options);
		});
		await worker.idle();
		expect(await galleryStagingStore(s.db).charged()).toHaveLength(1);
		expect(s.links.at(-1)).toMatchObject({ url: replacement[0].file_url });
		expect(await s.get()).toMatchObject({
			save_tries: 0,
			save_outcome: JSON.stringify({ retryUntil: first + day }),
		});
	}
	state.time += 5000;
	worker.recheck();
	await worker.idle();
	expect(calls).toEqual(["status", "dns", "/image", "status", "status", "dns", "/image"]);
	expect((await originalStorage(s.db).get(id, 1))?.classification).toBe("verified");
});
