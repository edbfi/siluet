import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { lifetimeMs } from "../../db/access-store";
import { imageStagingLimit } from "../../db/gallery-staging";
import { claimOwner, revokeSession } from "../../db/owner-session.fixture";
import { firstPairWork } from "../../db/pair-completion";
import { providerStore } from "../../db/provider-store";
import { createAutoSave } from "../gallery/auto-save";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import { originalStorage } from "../gallery/original-storage";
import { captured, frame } from "../gallery/pair-verification.fixture";
import { pairFiles } from "../queue/happywan-pair.fixture";
import { setup } from "./pair-handoff.fixture";

const digest = "a".repeat(64);
async function missing() {
	const f = await openDelivery();
	await claimOwner(f.db, "owner", digest, now);
	const h = await setup(f);
	const { id, controls } = h;
	controls.item = { url: pairFiles.url };
	await h.refresh();
	const clip = await h.claim(1);
	await h.saves.settlePairStaged(clip, () => controls.time, "disk");
	clip.releaseWriter();
	controls.time += 15000;
	controls.item = { ...pairFiles };
	const { pairRetryOptions, retryPair } = h.jobs;
	if (!pairRetryOptions || !retryPair) throw Error("Missing guarded actions");
	const options = () => pairRetryOptions(id, digest);
	const read = () => f.db.use((db) => firstPairWork(db, id, controls.time, "settle"));
	const submit = async (position: 1 | 2, signature: string) =>
		retryPair({ id, digest, position, signature }, new AbortController().signal);
	return {
		f,
		h,
		controls,
		options,
		submit,
		read,
		async [Symbol.asyncDispose]() {
			await h.jobs.close();
			await f[Symbol.asyncDispose]();
		},
	};
}
test.each([1, 2] as const)("one explicit action recovers only position %d", async (position) => {
	await using t = await missing();
	const { controls, options, submit, read, h } = t;
	const signature = (await options()).find((o) => o.position === position)?.signature;
	if (!signature) throw Error("Missing retry option");
	expect(await submit(position === 1 ? 2 : 1, signature)).toBe(false);
	const before = await read();
	const sibling = before?.members.find((m) => m.position !== position);
	expect(await Promise.all([submit(position, signature), submit(position, signature)])).toEqual([
		true,
		false,
	]);
	expect(controls.reads).toBe(2);
	const current = await read();
	expect(current?.members.find((m) => m.position !== position)).toEqual(sibling);
	expect(current?.members.find((m) => m.position === position)).toMatchObject({
		generation: 2,
		tries: 0,
		cause: "retry",
		outcome: "pending",
		due: controls.time,
		bytes: 0,
	});
	expect(
		(await h.saves.stagedPairs(controls.time, () => controls.time))?.[0]?.positions,
	).toHaveLength(1);
	controls.time += 15000;
	expect(await submit(position, signature)).toBe(false);
	expect(controls.reads).toBe(2);
});
test("signing out during an explicit read prevents admission", async () => {
	await using t = await missing();
	const signature = (await t.options())[0]?.signature;
	if (!signature) throw Error("Missing retry option");
	t.controls.beforeReply = async () => {
		await revokeSession(t.f.db, digest);
	};
	expect(await t.submit(2, signature)).toBe(false);
	expect(t.controls.reads).toBe(2);
	expect((await t.read())?.members.every((m) => m.generation === 1 && m.rank === null)).toBe(true);
});

test("session expiry after reserving a Retry prevents the status request", async () => {
	await using t = await missing();
	const signature = (await t.options()).find((o) => o.position === 2)?.signature;
	if (!signature) throw Error("Missing frame retry");
	const end = t.controls.time + 1;
	await t.f.db.use((db) =>
		db.run(sql`UPDATE session SET created_at=${end - lifetimeMs} WHERE digest=${digest}`),
	);
	t.controls.afterRead = (row) => {
		if (row && typeof row === "object" && "read_token" in row && row.read_token !== null)
			t.controls.time = end;
	};
	expect(await t.submit(2, signature)).toBe(false);
	expect(t.controls.time).toBe(end);
	expect(t.controls.reads).toBe(1);
});

test("a reply that expires during admission still settles billing and shortens the frame deadline", async () => {
	await using t = await missing();
	const { controls, options, submit, read } = t;
	const signature = (await options()).find((o) => o.position === 2)?.signature;
	if (!signature) throw Error("Missing frame retry");
	controls.item = { last_frame_url: pairFiles.last_frame_url };
	controls.settled = true;
	const initial = controls.time;
	const expiry = initial + 1000;
	controls.expiry = expiry;
	controls.beforeReply = async () => {
		// Read and enter the write transaction in time. Finish at expiry.
		let ticks = 0;
		Object.defineProperty(controls, "time", { get: () => (++ticks <= 2 ? initial : expiry) });
	};
	const previous = await read();
	expect(await submit(2, signature)).toBe(true);
	const after = await read();
	expect(after?.job.billing).toContain('"settled"');
	expect(after?.job.expires_at).toBe(previous?.job.expires_at);
	expect(after?.members.find((m) => m.position === 2)).toMatchObject({
		generation: 1,
		rank: null,
		hold: "failed",
		cutoff: expiry,
		outcome: "missing",
	});
	expect((await options()).some((o) => o.position === 2)).toBe(false);
});

async function heldFrame() {
	const f = await openDelivery();
	await claimOwner(f.db, "owner", digest, now);
	const { h, save, finish } = await captured(f, undefined, frame.subarray(0, -2));
	for (const position of [2, 1] as const) {
		await save(position);
		await finish(position);
	}
	const { id, controls, jobs } = h;
	controls.time += 15000;
	const options = await jobs.pairRetryOptions?.(id, digest);
	expect(options).toMatchObject([{ position: 2, reason: "damaged" }]);
	const signature = options?.[0]?.signature;
	if (!signature) throw Error("Missing frame retry");
	const [, prior] = await originalStorage(f.db).list(id);
	return {
		f,
		h,
		prior,
		read: () => f.db.use((db) => firstPairWork(db, id, controls.time, "settle")),
		submit: () =>
			jobs.retryPair?.({ id, digest, position: 2, signature }, new AbortController().signal),
		async [Symbol.asyncDispose]() {
			await jobs.close();
			await f[Symbol.asyncDispose]();
		},
	};
}

test("Retry preserves the damaged frame until the worker verifies its replacement", async () => {
	await using t = await heldFrame();
	const { f, h, prior } = t;
	const { controls, jobs } = h;
	const tracker = jobs.pairWorker;
	if (!tracker) throw Error("Missing pair worker");
	const video = (await t.read())?.members.find((m) => m.position === 1);
	controls.item.last_frame_url = "https://cdn.example.net/replacement";
	expect(await t.submit()).toBe(true);
	expect((await t.read())?.members.find((m) => m.position === 2)).toMatchObject({
		generation: 2,
		cause: "retry",
		tries: 0,
		original: prior.revision,
		classification: "damaged",
		available: 1,
	});
	expect(await Bun.file(prior.path).exists()).toBe(true);
	const transport = {
		resolve: async () => "93.184.216.34",
		request: async (url: URL) => {
			f.calls.push(url.pathname);
			return new Response(frame);
		},
	};
	f.worker = createAutoSave(f.db, {
		now: () => controls.time,
		readForSave: async () => {
			f.calls.push("status");
			return { kind: "failed" };
		},
		readability: providerStore(f.db).jobReadability,
		transport,
		offlinePair: { tracker, transport },
	});
	f.worker.start();
	await f.worker.idle();
	expect(controls.reads).toBe(2);
	expect(f.calls).toEqual(["/replacement"]);
	const after = await t.read();
	expect(after?.members.find((m) => m.position === 1)).toEqual(video);
	expect(after?.members.find((m) => m.position === 2)).toMatchObject({
		generation: 2,
		classification: "verified",
		outcome: "saved",
		rank: null,
		hold: null,
	});
	expect(await Bun.file(prior.path).exists()).toBe(false);
});

test("a changed damaged frame invalidates Retry before reserving a read", async () => {
	await using t = await heldFrame();
	const before = await t.read();
	await Bun.write(t.prior.path, frame.subarray(2));
	expect(await t.h.jobs.pairRetryOptions?.(t.h.id, digest)).toEqual([]);
	expect(await t.submit()).toBe(false);
	expect(t.h.controls.reads).toBe(1);
	expect(await t.read()).toEqual(before);
});

test.each(["before", "after"])(
	"a lost reply %s commit cannot replay the Retry after restart",
	async (when) => {
		await using t = await missing();
		const { h, options, controls, submit, read } = t;
		const signature = (await options()).find((o) => o.position === 2)?.signature;
		if (!signature) throw Error("Missing frame retry");
		let held: Awaited<ReturnType<typeof options>>[number] | undefined;
		controls.beforeReply = async () => {
			held = (await options()).find((o) => o.position === 2);
			if (when === "before") controls.enabled = false;
		};
		const recorded = await submit(2, signature);
		expect(recorded).toBe(when === "after");
		expect(controls.reads).toBe(2);
		expect(held).toMatchObject({ delay: "pending", until: expect.any(Number) });
		controls.enabled = true;
		controls.beforeReply = async () => {};
		controls.time += 60000;
		await h.reopen();
		const retry = h.jobs.retryPair;
		if (!retry) throw Error("Missing retry action");
		expect(
			await retry({ id: h.id, position: 2, digest, signature }, new AbortController().signal),
		).toBeFalse();
		expect(controls.reads).toBe(2);
		expect((await read())?.members.find((m) => m.position === 2)?.generation).toBe(
			when === "after" ? 2 : 1,
		);
		await h.jobs.recoverPair?.(h.id);
		await h.jobs.recoverPair?.(h.id);
		expect(controls.reads).toBe(when === "after" ? 3 : 2);
	},
);

test.each([0, 2])(
	"a Gallery dispute at slot %d during Retry keeps billing and links but freezes both Save intents",
	async (slot) => {
		await using t = await missing();
		const { f, h, controls, submit, options } = t;
		const { id } = h;
		await f.db.use((db) =>
			db.run(sql`UPDATE image_job SET pause_reason='authorization' WHERE id=${id}`),
		);
		const signature = (await options()).find((o) => o.position === 2)?.signature;
		if (!signature) throw Error("Missing frame retry");
		const members = () =>
			f.db.use((db) =>
				db.all(sql`SELECT * FROM gallery_pair_member WHERE job_id=${id} ORDER BY position`),
			);
		const before = await members();
		const previous = await t.read();
		controls.settled = true;
		controls.expiry -= 60000;
		controls.beforeReply = async () => {
			await f.db.use((db) =>
				db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${id},${slot})`),
			);
		};
		const checked = await submit(2, signature);
		expect(
			await f.db.use((db) =>
				db.get(
					sql`SELECT read_token, pause_reason, expires_at, save_outcome, json_extract(billing,'$.status') AS status FROM image_job WHERE id=${id}`,
				),
			),
		).toEqual({
			read_token: null,
			pause_reason: null,
			expires_at: previous?.job.expires_at,
			save_outcome: previous?.job.save_outcome,
			status: "settled",
		});
		expect(checked).toBe(true);
		expect(await members()).toEqual(before);
		expect((await h.jobs.resultMetadata([id])).get(id)).toHaveLength(4);
		expect(await options()).toEqual([]);
	},
);

test("a disputed Retry records a new pause for a crossed task", async () => {
	await using t = await heldFrame();
	const { f, h } = t;
	const { id, controls } = h;
	controls.item = { ...pairFiles, task_id: "crossed" };
	controls.beforeReply = async () => {
		await f.db.use((db) =>
			db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,save_attempt)
   SELECT 'outside','fixture','poyo',1,'{}','completed','fixture',1,writing_attempt FROM gallery_original WHERE job_id=${id} AND position=2`),
		);
	};
	expect(await t.submit()).toBe(true);
	expect(
		await f.db.use((db) =>
			db.get(sql`SELECT read_token, pause_reason FROM image_job WHERE id=${id}`),
		),
	).toEqual({ read_token: null, pause_reason: "unknown-status" });
	expect((await h.jobs.detail(id))?.job.canRefresh).toBe(false);
});

test.each(["in flight", "during commit"])(
	"stored Save expiry %s stops admission without dropping the status",
	async (when) => {
		await using t = await missing();
		const { controls, submit, options, read } = t;
		const end = controls.expiry;
		controls.time = end - 1;
		const signature = (await options()).find((o) => o.position === 2)?.signature;
		if (!signature) throw Error("Missing frame retry");
		controls.settled = true;
		controls.expiry += 60000;
		controls.beforeReply = async () => {
			if (when === "in flight") controls.time = end;
			else {
				let ticks = 0;
				Object.defineProperty(controls, "time", { get: () => (++ticks <= 2 ? end - 1 : end) });
			}
		};
		const checked = await submit(2, signature);
		const after = await read();
		expect(after?.job.billing).toContain('"settled"');
		expect(checked).toBe(true);
		expect(after?.job.read_token).toBeNull();
		expect(after?.job.expires_at).toBe(end);
		expect(after?.members.every((m) => m.generation === 1 && m.rank === null)).toBe(true);
	},
);

test("a stale Retry cannot consume a concurrent manual Refresh", async () => {
	await using t = await missing();
	await Promise.all([t.submit(2, "0".repeat(64)), t.h.jobs.refresh(t.h.id, "status")]);
	expect(t.controls.reads).toBe(2);
	expect((await t.read())?.members.every((m) => m.generation === 1)).toBe(true);
});

test("a damaged frame changed during Retry prevents replacement without losing billing or links", async () => {
	await using t = await heldFrame();
	const { controls, id, jobs } = t.h;
	controls.settled = true;
	controls.expiry -= 60000;
	controls.beforeReply = async () => {
		await Bun.write(t.prior.path, frame.subarray(2));
	};
	expect(await t.submit()).toBe(true);
	const current = await t.read();
	expect(current?.job.billing).toContain('"settled"');
	expect(current?.members.find((m) => m.position === 2)).toMatchObject({
		hold: "failed",
		generation: 1,
		rank: null,
		original: t.prior.revision,
		cutoff: controls.expiry,
	});
	expect((await jobs.resultMetadata([id])).get(id)).toHaveLength(4);
});

test("a refused recovery snapshot sends nothing and leaves the one read for a later lost link", async () => {
	await using f = await openDelivery();
	await claimOwner(f.db, "owner", digest, now);
	const h = await setup(f);
	const { id, controls, jobs, saves } = h;
	const tracker = jobs.pairWorker;
	if (!tracker || !jobs.recoverPair || !jobs.retryPair) throw Error("Missing guarded actions");
	const checkModels = (at: number) =>
		f.db.use((db) => db.run(sql`UPDATE provider_inventory SET checked_at=${at}`));
	const lapse = {
		resolve: async () => {
			await checkModels(1);
			return "93.184.216.34";
		},
		request: async () => new Response(frame),
	};
	await h.refresh();
	// The waiting clip loses its link without a transfer, so a read cannot cover it.
	const first = await h.claim(2);
	expect(
		await tracker.capture(first, {
			...lapse,
			resolve: async () => {
				tracker.cleanupSnapshot()([], controls.time, new Map());
				return lapse.resolve();
			},
		}),
	).toBe("fenced");
	controls.time += 15000;
	await checkModels(controls.time);
	expect(await tracker.pendingRead(id)).toBe(true);
	for (let i = 0; i < 3; i++) {
		await jobs.recoverPair(id);
		expect(await tracker.pendingRead(id)).toBe(false);
		controls.time += 15000;
	}
	expect(controls.reads).toBe(1);
	for (const position of [2, 1] as const) {
		const claim = await h.claim(position);
		await saves.settlePairStaged(claim, () => controls.time, "disk");
		claim.releaseWriter();
	}
	const signature = (await jobs.pairRetryOptions?.(id, digest))?.find(
		(o) => o.position === 2,
	)?.signature;
	if (!signature) throw Error("Missing frame retry");
	expect(
		await jobs.retryPair({ id, digest, position: 2, signature }, new AbortController().signal),
	).toBe(true);
	expect(controls.reads).toBe(2);
	// Lose the retried link, then its replacement. Only the first gets a read.
	for (const reads of [3, 3]) {
		const queue = await saves.stagedPairs(controls.time, () => controls.time);
		const job = queue?.[0]?.job;
		if (!job) throw Error("Missing retried frame");
		const claim = await saves.claimPairStaged(
			{ job, position: 2, generation: 2, cause: "retry" },
			{
				clock: () => controls.time,
				limit: imageStagingLimit,
				canSchedule: () => true,
				reserveWriter: () => () => {},
			},
		);
		if (!claim || typeof claim === "string") throw Error("Missing frame claim");
		expect(await tracker.capture(claim, lapse)).toBe("fenced");
		controls.time += 15000;
		await checkModels(controls.time);
		await jobs.recoverPair(id);
		expect(controls.reads).toBe(reads);
	}
	await jobs.close();
});
