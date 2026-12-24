import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { inventoryFreshMs } from "../../shared/providers/inventory";
import { now, openDelivery } from "../services/gallery/original-delivery.fixture";
import { pendingReplacement } from "../services/gallery/seedance-pair-verification.fixture";
import { item, setup } from "../services/jobs/seedance-pair-lookup.fixture";
import {
	seedanceTaskContract,
	validSeedancePairAgreement,
} from "../services/queue/contracts/seedance-pair-claim";
import { historicalFastPair, models } from "../services/queue/seedance-pair.fixture";
import { imageStagingLimit, stagingWriters } from "./gallery-staging";
import { imageJobStore } from "./image-job-store";
import { stagePairIntent } from "./pair-intent.fixture";
import { claimedPairWork, type PairSlot } from "./pair-staging";
import { stageOrdinary } from "./pair-staging.fixture";
import { reviewSignerIn } from "./review-signature";
import { saveIntentStore, seedancePairWriters } from "./save-intent";
import { bytes, completed, writers } from "./seedance-pair-staging.fixture";

test("only export planning omits the charge for a staged or displaced Seedance file", async () => {
	await using f = await openDelivery();
	const { writer, verify, row } = await pendingReplacement(f);
	const charge = [{ attempt: writer.token, bytes }];
	const check = async () => {
		expect(await f.db.use(stagingWriters)).toBeEmpty();
		expect(await f.db.use((db) => stagingWriters(db, "recovery"))).toEqual(charge);
		expect(await f.db.use((db) => stagingWriters(db, "export", writer.token))).toEqual(charge);
	};
	await check();
	await verify.finish(row, new AbortController().signal);
	await check();
});

test.each(models)(
	"%s first completion reserves the frame before the clip and returns both ranks unused",
	async (model) => {
		await using f = await openDelivery();
		const { pending, permits, reserve, take, check, release, controls, slots } = await completed(
			f,
			model,
		);
		const [frame, video] = pending;
		const happyWan = saveIntentStore(f.db, () => true);
		expect(await reserve(frame, undefined, happyWan.claimPairStaged)).toBeUndefined();
		expect(await reserve(video)).toBe("refresh");
		const a = await take(frame);
		const b = await take(video);
		expect(a.token).not.toBe(b.token);
		expect(permits.size).toBe(2);
		const charges = await f.db.use(stagingWriters);
		for (const writer of [a, b]) {
			expect(charges).toContainEqual({ attempt: writer.token, bytes });
			expect(await check(writer)).toBeTrue();
		}
		expect(
			await f.db.use((db) => db.transaction((tx) => claimedPairWork(tx, a, controls.time))),
		).toBeUndefined();
		expect(await happyWan.releasePairStaged(a)).toBeFalse();
		if (model === models[0]) {
			for (const change of [
				{ token: b.token },
				{ position: b.position },
				{ rank: b.rank },
				{ claimedAt: a.claimedAt + 1 },
				{ due: a.due + 1 },
				{ tries: 1 },
				{ generation: 2 },
				{ job: { ...a.job, business_id: "other" } },
			]) {
				const stale = { ...a, ...change };
				expect(await check(stale)).toBeFalse();
				expect(await release(stale)).toBeFalse();
			}
		}
		a.releaseWriter();
		expect(await release(a)).toBeTrue();
		expect(await f.db.use(stagingWriters)).toEqual([{ attempt: b.token, bytes }]);
		expect(await check(b)).toBeTrue();
		controls.enabled = false;
		expect(await check(b)).toBeFalse();
		b.releaseWriter();
		expect(await release(b)).toBeTrue();
		expect(permits.size).toBe(0);
		expect(await slots()).toEqual(pending);
		expect(await f.db.use((db) => db.all(sql`SELECT bytes FROM gallery_staging`))).toEqual([
			{ bytes: 0 },
			{ bytes: 0 },
		]);
		expect(await f.db.use((db) => db.all(sql`SELECT 1 FROM gallery_original`))).toBeEmpty();
		expect(controls.posts).toBe(1);
		expect(controls.reads).toHaveLength(1);
	},
);

test("the writer rechecks time, listing, access and source after reading its claim", async () => {
	await using f = await openDelivery();
	const { pending, take, release, controls } = await completed(f);
	const a = await take(pending[0]);
	const time = controls.time;
	let available = true;
	const store = seedancePairWriters(
		f.db,
		() => controls.enabled,
		() => available,
	);
	const recheck = (end: number, change?: () => void) => {
		let first = true;
		return store.revalidate(a, () => {
			if (!first) {
				change?.();
				return end;
			}
			first = false;
			return time;
		});
	};
	expect(await recheck(time - 1)).toBeFalse();
	expect(await recheck(now + 300_000)).toBeFalse();
	await f.db.use((db) =>
		db.run(sql`UPDATE provider_inventory SET checked_at=${time - inventoryFreshMs + 1}`),
	);
	expect(await recheck(time)).toBeTrue();
	expect(await recheck(time + 1)).toBeFalse();
	expect(
		await recheck(time, () => {
			controls.enabled = false;
		}),
	).toBeFalse();
	controls.enabled = true;
	expect(
		await recheck(time, () => {
			available = false;
		}),
	).toBeFalse();
	a.releaseWriter();
	expect(await release(a)).toBeTrue();
});

test.each([
	["held video", { ...item, format: "mov" }, 2],
	["missing frame", { url: item.url }, 1],
] as const)(
	"with a %s only the live sibling can reserve, until the handoff is closed",
	async (_, result, position) => {
		await using f = await openDelivery();
		const read = await setup(f);
		await read.claim();
		read.controls.time += 5000;
		await read.lookup(() =>
			Response.json({ ...read.task, result: { type: "video", data: [result] } }),
		);
		const { pending, take, reserve, release, check } = await writers(f, read);
		const [slot] = pending;
		expect(slot.position).toBe(position);
		expect(await reserve({ ...slot, position: position === 1 ? 2 : 1 })).toBeUndefined();
		const writer = await take(slot);
		read.tracker.clear();
		expect(await check(writer)).toBeFalse();
		writer.releaseWriter();
		expect(await release(writer)).toBeTrue();
		expect(await reserve(slot)).toBeUndefined();
	},
);

test.each(["missing", "copied"])(
	"a %s observation leaves both durable ranks unclaimable",
	async (mode) => {
		await using f = await openDelivery();
		const read = await setup(f);
		const publish = read.tracker.committed;
		read.tracker.committed = (result) => {
			if (mode === "copied") publish({ ...result, reply: { ...result.reply } });
		};
		await read.claim();
		read.controls.time += 5000;
		await read.lookup();
		const { pending, reserve } = await writers(f, read);
		expect(pending).toHaveLength(2);
		for (const slot of pending) expect(await reserve(slot)).toBeUndefined();
	},
);

test("losing the source after the last queue read rolls back the charge", async () => {
	await using f = await openDelivery();
	const { pending, controls, reserve, permits, slots } = await completed(f);
	let available = true;
	const store = seedancePairWriters(
		f.db,
		() => controls.enabled,
		() => available,
	);
	const writer = await reserve(pending[0], undefined, (reservation, options) =>
		store.claimPairStaged(reservation, {
			...options,
			refresh() {
				if (permits.size) available = false;
				return false;
			},
		}),
	);
	expect(available).toBeFalse();
	expect(writer).toBeUndefined();
	expect(permits.size).toBe(0);
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	expect(await slots()).toEqual(pending);
});

test.each(["withdrawal", "clock rollback", "expiry", "lost handoff", "unreadable key"])(
	"reservation rolls back and returns the permit on %s",
	async (reason) => {
		await using f = await openDelivery();
		const read = await setup(f);
		await read.claim();
		read.controls.time += 5000;
		await read.lookup();
		const { pending, controls, reserve, permits, slots } = await writers(f, read);
		if (reason === "unreadable key")
			await f.db.use((db) =>
				db.run(sql`CREATE TRIGGER damage_key AFTER UPDATE OF bytes ON gallery_staging
		BEGIN UPDATE provider_credential SET ciphertext=substr(ciphertext,1,length(ciphertext)-2) WHERE provider='toapis'; END`),
			);
		let reserved = false;
		expect(
			await reserve(pending[0], () => {
				reserved = true;
				if (reason === "withdrawal") controls.enabled = false;
				if (reason === "clock rollback") controls.time--;
				if (reason === "expiry") controls.time = read.task.expires_at * 1000;
				if (reason === "lost handoff") read.tracker.clear();
			}),
		).toBeUndefined();
		expect(reserved).toBeTrue();
		expect(permits.size).toBe(0);
		expect(await f.db.use(stagingWriters)).toBeEmpty();
		expect(await slots()).toEqual(pending);
	},
);

test.each([
	["missing key", sql`DELETE FROM provider_credential WHERE provider='toapis'`],
	[
		"unreadable key",
		sql`UPDATE provider_credential SET ciphertext=substr(ciphertext,1,length(ciphertext)-2) WHERE provider='toapis'`,
	],
	[
		"changed revision",
		sql`UPDATE provider_credential SET revision=revision+1 WHERE provider='toapis'`,
	],
	["HappyWan listing", sql`UPDATE provider_inventory SET models='["happywan"]'`],
	["Mini listing", sql`UPDATE provider_inventory SET models='["seedance-2-mini"]'`],
	["failed listing", sql`UPDATE provider_inventory SET outcome='unavailable',models=NULL`],
	["stale listing", sql`UPDATE provider_inventory SET checked_at=${now - inventoryFreshMs}`],
	["clock behind last update", sql`UPDATE image_job SET updated_at=${now + 5001}`],
	["expired task", sql`UPDATE image_job SET expires_at=${now + 5000}`],
] as const)("%s blocks new work and revalidation but permits clean release", async (_, change) => {
	await using f = await openDelivery();
	const { pending, reserve, take, release, check } = await completed(f);
	const [frame, video] = pending;
	const writer = await take(frame);
	await f.db.use((db) => db.run(change));
	expect(await check(writer)).toBeFalse();
	expect(await reserve(video)).toBeUndefined();
	writer.releaseWriter();
	expect(await release(writer)).toBeTrue();
});

test.each([
	["claim seal", sql`UPDATE image_job SET contract=json_set(contract,'$.seal','invalid')`],
	["task seal", sql`UPDATE image_job SET contract=json_set(contract,'$.taskSeal','invalid')`],
	["ordinary owner", sql`INSERT INTO gallery_staging(job_id) SELECT id FROM image_job`],
] as const)(
	"a conflicting %s freezes both ranks including the charged writer",
	async (_, change) => {
		await using f = await openDelivery();
		const { pending, take, check, release, reserve } = await completed(f);
		const [frame, video] = pending;
		const writer = await take(frame);
		writer.releaseWriter();
		await f.db.use((db) => db.run(change));
		expect(await check(writer)).toBeFalse();
		expect(await reserve(video)).toBeUndefined();
		expect(await release(writer)).toBeFalse();
		expect(await f.db.use(stagingWriters)).toEqual([{ attempt: writer.token, bytes }]);
	},
);

test("a late conflicting receipt pauses the writer after a successful Mini lookup", async () => {
	await using f = await openDelivery();
	const read = await setup(f, models[1]);
	const sent = Promise.withResolvers<void>();
	const receipt = Promise.withResolvers<Response>();
	const sending = read.claim(() => {
		sent.resolve();
		return receipt.promise;
	});
	await sent.promise;
	read.controls.time += 6000;
	await imageJobStore(f.db).recover(read.controls.time);
	await read.lookup();
	const { pending, take, check, release, reserve } = await writers(f, read);
	const [frame, video] = pending;
	const writer = await take(frame);
	const { model, object, client_business_id } = read.task;
	receipt.resolve(Response.json({ id: "other", model, object, client_business_id }));
	await sending;
	expect((await read.job())?.pause_reason).toBe("unknown-status");
	expect(await check(writer)).toBeFalse();
	expect(await reserve(video)).toBeUndefined();
	writer.releaseWriter();
	expect(await release(writer)).toBeTrue();
});

test("the first writer cannot use a file batch, a retired Fast task or a later signed intent", async () => {
	await using f = await openDelivery();
	const {
		row,
		pending: [frame],
	} = await completed(f);
	if (!row.task_id || row.submission_recorded_at === null) throw Error("Missing task");
	const sign = await f.db.use(reviewSignerIn);
	const { prior, sealed } = historicalFastPair(row, sign);
	const contract = seedanceTaskContract(
		sealed(prior),
		sign,
		row.task_id,
		row.submission_recorded_at,
	);
	const old = { ...row, contract };
	expect(validSeedancePairAgreement(old, sign)).toBeTrue();
	// Give the scheduler an unconditional pass to isolate the database authority.
	const store = seedancePairWriters(
		f.db,
		() => true,
		() => true,
	);
	const claim = (job: typeof row, slot: PairSlot) =>
		store.claimPairStaged(
			{ job, ...slot },
			{
				clock: () => now + 5000,
				limit: imageStagingLimit,
				canSchedule: () => true,
				reserveWriter: () => () => {},
			},
		);
	await f.db.use((db) => db.run(sql`UPDATE image_job SET file_owner='other'`));
	expect(await claim({ ...row, file_owner: "other" }, frame)).toBeUndefined();
	await f.db.use((db) => db.run(sql`UPDATE image_job SET file_owner=NULL, contract=${contract}`));
	expect(await claim(old, frame)).toBeUndefined();
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			await tx.run(sql`UPDATE image_job SET contract=${row.contract}`);
			await stagePairIntent(
				tx,
				row.id,
				{ 1: 2, 2: 2 },
				{ 1: "download-again", 2: "download-again" },
			);
		}),
	);
	expect(await claim(row, { ...frame, generation: 2, cause: "download-again" })).toBeUndefined();
});

test("an older ordinary rank wins FIFO and its retained charge counts against Seedance", async () => {
	await using f = await openDelivery();
	await stageOrdinary(f, imageStagingLimit - bytes + 1);
	const { pending, reserve, take, release } = await completed(f);
	const [frame, video] = pending;
	expect(await reserve(frame)).toBe("refresh");
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET pause_reason='authorization' WHERE id='ordinary'`),
	);
	expect(await reserve(frame)).toBe("capacity");
	await f.db.use((db) =>
		db.run(sql`UPDATE gallery_staging SET bytes=bytes-1 WHERE job_id='ordinary'`),
	);
	const writer = await take(frame);
	expect(await reserve(video)).toBe("capacity");
	writer.releaseWriter();
	expect(await release(writer)).toBeTrue();
});

test("an earlier Fast pair keeps priority over Mini only while its handoff is live", async () => {
	await using f = await openDelivery();
	const first = await setup(f);
	await first.claim();
	first.controls.time += 5000;
	await first.lookup();
	const next = await setup(f, models[1]);
	next.task.id = "mini_task";
	next.controls.time = first.controls.time + 5000;
	await next.claim();
	next.controls.time += 5000;
	await next.lookup();
	const { ready } = next.tracker;
	next.tracker.ready = (job, slot, time) =>
		first.tracker.ready(job, slot, time) || ready(job, slot, time);
	const { pending, reserve, take, release } = await writers(f, next);
	const [frame] = pending;
	expect(await reserve(frame)).toBe("refresh");
	first.tracker.clear();
	const writer = await take(frame);
	writer.releaseWriter();
	expect(await release(writer)).toBeTrue();
});
