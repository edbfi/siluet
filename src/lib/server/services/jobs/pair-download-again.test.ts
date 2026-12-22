import { expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { imageStagingLimit } from "../../db/gallery-staging";
import { claimOwner } from "../../db/owner-session.fixture";
import { firstPairWork } from "../../db/pair-completion";
import { pairRemoval } from "../../db/pair-removal";
import { completedRemovalSnapshot, narrowCompletedRemoval } from "../../db/pair-removal-receipt";
import { providerKeyFilename } from "../../db/provider-key";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { originalStorage } from "../gallery/original-storage";
import { captured, frame } from "../gallery/pair-verification.fixture";

const digest = "a".repeat(64);

async function removed(f: DeliveryFixture, frameUntil?: number) {
	await claimOwner(f.db, "owner", digest, now);
	const { h, save } = await captured(f);
	const { id, controls } = h;
	const storage = originalStorage(f.db);
	const removal = pairRemoval(f.db, () => true);
	const option = () => h.jobs.pairAgainOption?.(id, digest);
	const remove = async () => {
		const [file] = await storage.list(id);
		expect(
			await removal.fence(id, file.position, file.revision, "remove-both", () => {}),
		).toBeDefined();
		expect(await option()).toBeUndefined();
		expect(await storage.jointRemoval(() => true).finish(id)).toBe("complete");
	};
	await save(1);
	await save(2);
	await remove();
	controls.time += 15000;
	if (frameUntil !== undefined) {
		await f.db.use((db) =>
			db.transaction(async (tx) => {
				const receipt = await completedRemovalSnapshot(tx, id);
				if (!receipt) throw Error("Missing joint removal");
				await narrowCompletedRemoval(tx, id, receipt.raw, { frameUntil });
			}),
		);
	}
	const offer = await option();
	expect(offer?.positions).toEqual([2, 1]);
	const signature = offer?.signature;
	if (!signature) throw Error("Expected Download again");
	const submit = () => h.jobs.retryPair?.({ id, digest, signature }, new AbortController().signal);
	return {
		h,
		controls,
		submit,
		remove,
		option,
		read: () => f.db.use((db) => firstPairWork(db, id, controls.time, "settle")),
		async [Symbol.asyncDispose]() {
			await h.jobs.close();
		},
	};
}

test("Download again replaces the exact joint removal once and both files can be removed again", async () => {
	await using f = await openDelivery();
	await using t = await removed(f);
	const { h, controls, submit, remove, option, read } = t;
	const { id, jobs } = h;
	expect(await Promise.all([submit(), submit()])).toEqual([true, false]);
	expect(controls.reads).toBe(2);
	expect(await option()).toBeUndefined();
	const work = await read();
	expect(work?.members).toMatchObject(
		[2, 1].map((position) => ({
			position,
			cause: "download-again",
			generation: 2,
			tries: 0,
			outcome: "pending",
		})),
	);
	if (!work) throw Error("Expected two queued downloads");
	const writer = await h.saves.claimPairStaged(
		{ job: work.job, position: 2, cause: "download-again", generation: 2 },
		{
			clock: () => controls.time,
			limit: imageStagingLimit,
			canSchedule: () => true,
			reserveWriter: () => () => {},
		},
	);
	if (!writer || typeof writer === "string") throw Error("Expected last-frame writer");
	expect(
		await jobs.capturePair?.(writer, {
			resolve: async () => "93.184.216.34",
			request: async () => new Response(frame),
		}),
	).toBe("saved");
	await remove();
	const receipt = await f.db.use((db) => completedRemovalSnapshot(db, id));
	expect(receipt?.members.map((m) => m.generation)).toEqual([2, 2]);
	controls.time += 15000;
	expect((await option())?.signature).toBeDefined();
	expect(await submit()).toBe(false);
	expect(controls.reads).toBe(2);
});

test.each(["available", "missing"])(
	"Download again queues only the clip when the %s frame expires during admission",
	async (frameState) => {
		await using f = await openDelivery();
		const frameUntil = now + 31000;
		await using t = await removed(f, frameUntil);
		const { controls } = t;
		if (frameState === "missing") delete controls.item.last_frame_url;
		controls.beforeReply = async () => {
			// Enter settlement in time, then cross the frame deadline under the write lock.
			controls.afterRead = (row) => {
				if (row && typeof row === "object" && "read_token" in row && row.read_token !== null)
					controls.time = frameUntil;
			};
		};
		expect(await t.submit()).toBe(true);
		expect(controls.reads).toBe(2);
		expect((await t.read())?.members).toMatchObject([
			{
				position: 2,
				generation: 1,
				cause: "completion",
				outcome: "failed",
				hold: "failed",
				rank: null,
				cutoff: 0,
				details: '{"retryUntil":0,"reason":"expired"}',
			},
			{
				position: 1,
				generation: 2,
				cause: "download-again",
				outcome: "pending",
				due: frameUntil,
				cutoff: controls.expiry,
				rank: expect.any(Number),
			},
		]);
	},
);

test.each(["before", "after"])(
	"a reply lost %s commit cannot replay Download again after restart",
	async (when) => {
		await using f = await openDelivery();
		await using t = await removed(f);
		const { h, controls, submit, option } = t;
		const receipt = () => f.db.use((db) => completedRemovalSnapshot(db, h.id));
		const prior = await receipt();
		const key = join(f.db.directory, providerKeyFilename);
		if (when === "before") controls.beforeReply = async () => chmodSync(key, 0o640);
		try {
			expect(await submit()).toBe(when === "after");
		} finally {
			if (when === "before") chmodSync(key, 0o600);
		}
		expect(controls.reads).toBe(2);
		controls.beforeReply = async () => {};
		controls.time += 60000;
		await h.reopen();
		expect(await submit()).toBe(false);
		expect(controls.reads).toBe(2);
		if (when === "before") {
			expect((await receipt())?.raw).toBe(prior?.raw);
			expect((await option())?.signature).toBeDefined();
		} else {
			expect((await t.read())?.members.map((m) => m.generation)).toEqual([2, 2]);
		}
		await h.jobs.recoverPair?.(h.id);
		await h.jobs.recoverPair?.(h.id);
		expect(controls.reads).toBe(when === "after" ? 3 : 2);
	},
);

test("the last Download again cutoff can close in flight without losing billing", async () => {
	await using f = await openDelivery();
	await using t = await removed(f);
	const { controls, submit, h } = t;
	const receipt = () => f.db.use((db) => completedRemovalSnapshot(db, h.id));
	const end = controls.expiry;
	controls.time = end - 1;
	controls.settled = true;
	controls.beforeReply = async () => {
		controls.time = end;
	};
	expect(await submit()).toBe(true);
	const current = await receipt();
	expect(current?.job.read_token).toBeNull();
	expect(current?.job.billing).toContain('"settled"');
	expect(current?.members.map((m) => m.retryUntil)).toEqual([0, 0]);
	expect(await t.option()).toBeUndefined();
	expect(await t.read()).toBeUndefined();
});

test("an unsuccessful Download again closes a position expiring during the check", async () => {
	await using f = await openDelivery();
	await using t = await removed(f, now + 31000);
	const { h, controls } = t;
	const receipt = () => f.db.use((db) => completedRemovalSnapshot(db, h.id));
	const before = await receipt();
	controls.temporary = true;
	let waiting: Awaited<ReturnType<typeof t.option>>;
	controls.beforeReply = async () => {
		waiting = await t.option();
		controls.time = now + 31000;
	};
	expect(await t.submit()).toBe(true);
	const current = await receipt();
	expect(current?.members.map((m) => m.retryUntil)).toEqual([0, controls.expiry]);
	expect(current?.job.save_hold).toBe("removed");
	expect(current?.members.map((m) => m.reason)).toEqual(before?.members.map((m) => m.reason));
	expect(waiting).toMatchObject({ delay: "pending", until: now + 45000 });
	expect(waiting).not.toHaveProperty("signature", expect.any(String));
});

test("removing a file with an unsent recovery read leaves one for a later Download again", async () => {
	await using f = await openDelivery();
	await using t = await removed(f);
	const { h, controls, remove, option } = t;
	const { id, jobs, saves } = h;
	const tracker = jobs.pairWorker;
	if (!tracker) throw Error("Missing pair worker");
	const checkModels = (at: number) =>
		f.db.use((db) => db.run(sql`UPDATE provider_inventory SET checked_at=${at}`));
	const again = async () => {
		const signature = (await option())?.signature;
		if (!signature) throw Error("Expected Download again");
		return jobs.retryPair?.({ id, digest, signature }, new AbortController().signal);
	};
	const transfer = async (position: 1 | 2, generation: number, lapse: boolean) => {
		const job = (await t.read())?.job;
		if (!job) throw Error("Missing queued pair");
		const writer = await saves.claimPairStaged(
			{ job, position, cause: "download-again", generation },
			{
				clock: () => controls.time,
				limit: imageStagingLimit,
				canSchedule: (_, slot) => slot !== 0 && slot.position === position,
				reserveWriter: () => () => {},
			},
		);
		if (!writer || typeof writer === "string") throw Error("Expected writer");
		const result = await tracker.capture(writer, {
			resolve: async () => {
				if (lapse) await checkModels(1);
				return "93.184.216.34";
			},
			request: async () => new Response(frame),
		});
		if (lapse) await checkModels(controls.time);
		return result;
	};
	expect(await again()).toBe(true);
	expect(await transfer(2, 2, true)).toBe("fenced");
	expect(await transfer(1, 2, false)).toBe("saved");
	tracker.cleanupSnapshot()([], controls.time, new Map());
	expect(await tracker.pendingRead(id)).toBe(true);
	await remove();
	tracker.discard(id);
	expect(await tracker.pendingRead(id)).toBe(false);
	controls.time += 15000;
	expect(await again()).toBe(true);
	expect(controls.reads).toBe(3);
	for (const position of [2, 1] as const) expect(await transfer(position, 3, true)).toBe("fenced");
	controls.time += 15000;
	await jobs.recoverPair?.(id);
	expect(controls.reads).toBe(4);
});
