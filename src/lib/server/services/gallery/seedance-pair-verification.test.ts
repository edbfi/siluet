import { expect, mock, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { unlinkSync } from "node:fs";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { discardSeedanceCapture, originalRecords } from "../../db/gallery-original";
import { seedanceCompletionWork } from "../../db/pair-completion";
import { stagePairIntent } from "../../db/pair-intent.fixture";
import { stageOrdinary } from "../../db/pair-staging.fixture";
import { pairFile, seedancePairOriginals } from "../../db/pair-verification";
import { providerKeyFilename, TemporaryProviderKeyError } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore, seedancePairWriters } from "../../db/save-intent";
import { bytes, completed } from "../../db/seedance-pair-staging.fixture";
import { png } from "../media-cleanup/original.fixture";
import { models } from "../queue/seedance-pair.fixture";
import type { Transport } from "./download";
import * as integrity from "./file-integrity";
import { type DeliveryFixture, now, openDelivery } from "./original-delivery.fixture";
import { deliveryRevision, originalStorage } from "./original-storage";
import { pairUnlinker } from "./pair-retirement";
import { inspectPairFile, pairVerification, seedancePairVerification } from "./pair-verification";
import { captured, frame, shortClip } from "./pair-verification.fixture";
import { createSlots } from "./slots";
import * as image from "./verify-image";

const clip = retimeClip(h264Aac(), 16, 2);
const edit = "moov/trak#0/edts/elst";
const signal = new AbortController().signal;
const states = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(sql`SELECT m.position,m.outcome,m.hold,m.tries,m.width,m.height,m.saved_at,m.duration_ms,
			m.revision,o.classification,o.available,o.reason FROM gallery_pair_member m
			JOIN gallery_original o ON o.job_id=m.job_id AND o.position=m.position ORDER BY m.position`),
	);

async function setup(f: DeliveryFixture, model = models[0], linked = true) {
	const h = await completed(f, model);
	const imageWriter = await h.take(h.pending[0]);
	const videoWriter = await h.take(h.pending[1]);
	const calls: string[] = [];
	const save = async (position: 1 | 2, body = position === 1 ? clip : frame) => {
		const writer = position === 1 ? videoWriter : imageWriter;
		const result = await h.tracker.capture(writer, {
			resolve: async () => "93.184.216.34",
			async request(url) {
				calls.push(url.pathname);
				return new Response(body);
			},
		});
		expect(result).toBe("saved");
	};
	const slots = createSlots(1);
	const enabled = () => h.controls.enabled;
	const verify = linked
		? h.tracker.verification(slots)
		: seedancePairVerification(f.db, enabled, h.clock, slots);
	const happyWan = pairVerification(f.db, enabled, h.clock, slots);
	const finish = async (position: 1 | 2) => {
		const row = (await verify.pending()).find((m) => m.position === position);
		if (!row) throw Error("Missing pending Seedance original");
		await verify.finish(row, signal);
	};
	return { h, calls, save, verify, happyWan, slots, finish, imageWriter, videoWriter };
}

async function damaged(f: DeliveryFixture, model = models[0]) {
	const setupPair = await setup(f, model);
	const { h, save, finish } = setupPair;
	const position = model === models[0] ? 2 : 1;
	const body = position === 2 ? frame.subarray(0, -2) : clip.subarray(0, -1);
	await save(position, body);
	await finish(position);
	const [prior] = await originalStorage(f.db).list(h.row.id);
	const rank = (await h.slots()).find((m) => m.position === position);
	if (!rank) throw Error("No replacement rank");
	const slot = { ...rank, previousRevision: prior.revision };
	h.controls.time = slot.due;
	const charged = () =>
		f.db.use((db) =>
			db.get(sql`SELECT bytes,attempt FROM gallery_staging WHERE position=${slot.rank}`),
		);
	return { ...setupPair, slot, prior, body, rank, charged };
}

test.each(models)(
	"%s promotes the verified replacement and releases the charge after cleanup",
	async (model) => {
		await using f = await openDelivery();
		const { h, slot, prior, body, save, finish, verify, happyWan, charged, calls } = await damaged(
			f,
			model,
		);
		const records = seedancePairOriginals(f.db, () => true);
		const [stale] = await records.scan("prior");
		const { position } = slot;
		const replacement = position === 1 ? clip : frame;
		const writer = await h.take(slot, h.tracker.claimReplacement);
		const transport: Transport = {
			resolve: async () => "93.184.216.34",
			async request(url) {
				calls.push(url.pathname);
				return new Response(replacement);
			},
		};
		expect(await h.tracker.capture(writer, transport)).toBe("saved");
		expect(await h.tracker.capture({ ...writer, releaseWriter() {} }, transport)).toBe("fenced");
		expect(calls).toEqual(position === 1 ? ["/clip", "/clip"] : ["/frame", "/frame"]);
		expect(await h.release(writer)).toBeFalse();
		expect(await h.store.reconcilePairCleanup(writer)).toBeFalse();
		expect(await h.reserve(slot, undefined, h.tracker.claimReplacement)).toBeUndefined();
		const work = await f.db.use((db) => seedanceCompletionWork(db, h.row.id, h.clock(), "settle"));
		const target = work?.members.find((m) => m.position === position);
		if (!work || !target) throw Error("Missing replacement");
		const original = pairFile(work, target);
		const candidate = pairFile(work, target, true);
		if (!original || !candidate) throw Error("Missing original or candidate");
		expect(original.revision).toBe(prior.revision);
		expect(candidate.revision).toBe(
			deliveryRevision(
				h.row,
				writer.token,
				position,
				createHash("sha256").update(replacement).digest("hex"),
			),
		);
		expect(await fs.readFile(prior.path)).toEqual(body);
		expect(await fs.readFile(`${f.db.directory}/original-${candidate.revision}`)).toEqual(
			replacement,
		);
		expect(await records.scan("original")).toBeEmpty();
		expect(await records.scan("prior", true)).toBeEmpty();
		expect(await verify.pending()).toEqual([candidate]);
		expect(await happyWan.pending()).toBeEmpty();
		for (const row of [stale, original, candidate]) {
			await expect(inspectPairFile(f.db, records, row)).rejects.toThrow("Stale pair original");
			await expect(happyWan.inspect(row, signal)).rejects.toThrow("Stale pair original");
			await expect(records.change(row, { kind: "missing" }, async () => true)).rejects.toThrow(
				"Stale pair original",
			);
		}
		const sibling = position === 1 ? 2 : 1;
		await save(sibling);
		await finish(sibling);
		await verify.finish(candidate, signal);
		await expect(verify.finish(candidate, signal)).rejects.toThrow("Stale pair original");
		const after = await f.db.use((db) => seedanceCompletionWork(db, h.row.id, h.clock(), "settle"));
		expect(after?.members.find((m) => m.position === position)).toMatchObject({
			outcome: "saved",
			original: candidate.revision,
			revision: candidate.revision,
			retirement: {
				kind: "promoted",
				revision: prior.revision,
				survivor: candidate.revision,
				token: writer.token,
			},
		});
		expect(await fs.readFile(prior.path)).toEqual(body);
		expect(h.timers.size).toBe(0);
		expect(await records.scan("original")).toMatchObject([
			{ position: sibling, member: { outcome: "saved" } },
		]);
		expect(await charged()).toEqual({ bytes, attempt: writer.token });
		const cleanup = h.tracker.retirements();
		const [displaced] = await cleanup.pending();
		expect(displaced.retirement.revision).toBe(prior.revision);
		expect(await originalStorage(f.db).pendingPairRetirements(() => true)).toBeEmpty();
		await cleanup.finish(displaced, signal);
		expect(await cleanup.pending()).toBeEmpty();
		expect(await charged()).toBeUndefined();
		expect(await Bun.file(prior.path).exists()).toBeFalse();
		expect(await fs.readFile(`${f.db.directory}/original-${candidate.revision}`)).toEqual(
			replacement,
		);
		expect(h.controls.posts).toBe(1);
		expect(h.controls.reads).toHaveLength(1);
	},
);

async function pendingReplacement(
	f: DeliveryFixture,
	replacement?: typeof frame,
	model = models[0],
) {
	const state = await damaged(f, model);
	const { h, slot, body, save, finish, verify } = state;
	const sibling = slot.position === 1 ? 2 : 1;
	await save(sibling);
	await finish(sibling);
	const writer = await h.take(slot, h.tracker.claimReplacement);
	expect(
		await h.tracker.capture(writer, {
			resolve: async () => "93.184.216.34",
			request: async () => new Response(replacement ?? body),
		}),
	).toBe("saved");
	const [row] = await verify.pending();
	const read = async () => {
		const work = await f.db.use((db) => seedanceCompletionWork(db, h.row.id, h.clock(), "settle"));
		const member = work?.members.find((m) => m.position === slot.position);
		if (!member) throw Error("Missing Seedance member");
		return member;
	};
	return { ...state, writer, row, read };
}

async function timed(f: DeliveryFixture, model = models[0]) {
	const state = await pendingReplacement(f, undefined, model);
	await state.verify.finish(state.row, signal);
	const cleanup = state.h.tracker.retryRetirements();
	const [item] = await cleanup.pending();
	return { ...state, cleanup, item };
}

test.each(models)(
	"%s releases a timed replacement at its original due time after the clock catches up",
	async (model) => {
		await using f = await openDelivery();
		const { h, prior, read, charged, writer, cleanup, item } = await timed(f, model);
		const due = h.clock() + 120_000;
		h.controls.time += 2_000;
		const [wake] = h.timers.keys();
		await wake();
		h.controls.time--;
		await expect(cleanup.finish(item, signal)).rejects.toThrow("Pair retry clock moved back");
		expect(await charged()).toEqual({ bytes, attempt: writer.token });
		expect(await cleanup.pending()).toEqual([item]);
		h.controls.time++;
		await cleanup.finish(item, signal);
		expect(await cleanup.pending()).toBeEmpty();
		expect(await charged()).toBeUndefined();
		expect(await read()).toMatchObject({ original: prior.revision, tries: 2, due, hold: null });
		const [next] = await h.slots();
		expect(next.rank).toBeGreaterThan(item.retirement.rank);
		h.controls.time = due;
		const retry = await h.take(
			{ ...next, previousRevision: prior.revision },
			h.tracker.claimReplacement,
		);
		expect(retry.tries).toBe(2);
		expect(h.controls.posts).toBe(1);
		expect(h.controls.reads).toHaveLength(1);
	},
);

test("rollback before classification defers cleanup only while retry authority holds", async () => {
	await using f = await openDelivery();
	const { h, prior, charged, read, cleanup, item } = await timed(f);
	h.controls.time--;
	await expect(cleanup.finish(item, signal)).rejects.toThrow("Pair retry clock moved back");
	expect(await cleanup.pending()).toEqual([item]);
	await fs.unlink(`${f.db.directory}/${providerKeyFilename}`);
	await cleanup.finish(item, signal);
	expect(await charged()).toBeUndefined();
	expect(await read()).toMatchObject({
		original: prior.revision,
		hold: "failed",
		due: null,
		rank: null,
	});
});

test("a lost retirement commit reply still binds the private source to the final try", async () => {
	await using f = await openDelivery();
	const { h, prior, cleanup, item } = await timed(f);
	const db = await f.db.use(async (db) => db);
	const transaction = db.transaction.bind(db);
	using _commit = spyOn(db, "transaction").mockImplementationOnce(async (work, options) => {
		await transaction(work, options);
		throw Error("lost retirement reply");
	});
	await expect(cleanup.finish(item, signal)).rejects.toThrow("lost retirement reply");
	const [next] = await h.slots();
	h.controls.time = next.due;
	const retry = await h.take(
		{ ...next, previousRevision: prior.revision },
		h.tracker.claimReplacement,
	);
	expect(retry.tries).toBe(2);
});

test("a rollback during the final survivor check defers the rank after unlink", async () => {
	await using f = await openDelivery();
	const { h, prior, charged, writer, cleanup, item } = await timed(f);
	const open = fs.open;
	const stat = fs.lstat;
	let syncing = false;
	let rechecked = false;
	using _key = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		if (path === f.db.directory) syncing = true;
		if (syncing && path === `${f.db.directory}/${providerKeyFilename}`) rechecked = true;
		return open(path, ...args);
	});
	using _stat = spyOn(fs, "lstat").mockImplementation((async (path, options) => {
		if (rechecked && path === prior.path) {
			expect(
				await Bun.file(`${f.db.directory}/original-${item.retirement.revision}`).exists(),
			).toBeFalse();
			h.controls.time--;
		}
		return stat(path, options);
	}) as typeof fs.lstat);
	await expect(cleanup.finish(item, signal)).rejects.toThrow("Pair retry clock moved back");
	expect(await charged()).toEqual({ bytes, attempt: writer.token });
	expect(await cleanup.pending()).toEqual([item]);
});

test.each(["size", "reason"])(
	"contradictory candidate %s preserves the file and charge",
	async (field) => {
		await using f = await openDelivery();
		const { row, charged, writer, body, cleanup } = await timed(f);
		await f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_pair_member SET details=json_set(details,${`$.retirement.candidate.${field}`},${field === "size" ? body.length - 1 : "container"}) WHERE position=2`,
			),
		);
		if (field === "reason") expect(await cleanup.pending()).toBeEmpty();
		else {
			const [item] = await cleanup.pending();
			await expect(cleanup.finish(item, signal)).rejects.toThrow("Pair candidate changed");
		}
		expect(await fs.readFile(`${f.db.directory}/original-${row.revision}`)).toEqual(body);
		expect(await charged()).toEqual({ bytes, attempt: writer.token });
	},
);

test.each(models)(
	"%s keeps the damaged candidate and charge when the prior disappears before release",
	async (model) => {
		await using f = await openDelivery();
		const { h, row, prior, read, charged, writer, body, cleanup, item } = await timed(f, model);
		await fs.unlink(prior.path);
		if (row.position === 1) {
			for (const revision of [prior.revision, row.revision]) {
				const poster = `${f.db.directory}/pair-poster-${revision}`;
				await fs.link(`${f.db.directory}/original-${row.revision}`, poster);
				await expect(cleanup.finish(item, signal)).rejects.toThrow("Pair retirement changed");
				await fs.unlink(poster);
			}
		}
		await cleanup.finish(item, signal);
		expect(await read()).toMatchObject({
			original: row.revision,
			tries: 2,
			hold: "failed",
			due: null,
			retirement: { kind: "promoted", revision: prior.revision },
		});
		expect(await charged()).toEqual({ bytes, attempt: writer.token });
		expect(await fs.readFile(`${f.db.directory}/original-${row.revision}`)).toEqual(body);
		expect(h.timers.size).toBe(0);
		const terminal = h.tracker.retirements();
		const [displaced] = await terminal.pending();
		await terminal.finish(displaced, signal);
		expect(await charged()).toBeUndefined();
		expect(await h.slots()).toBeEmpty();
	},
);

test("survivor loss during directory sync keeps the charge until both losses are confirmed", async () => {
	await using f = await openDelivery();
	const { h, row, prior, read, charged, writer, cleanup, item } = await timed(f);
	const open = fs.open;
	{
		using _sync = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
			if (path === f.db.directory) await fs.unlink(prior.path);
			return open(path, ...args);
		});
		await expect(cleanup.finish(item, signal)).rejects.toThrow("Pair retirement changed");
	}
	expect(await charged()).toEqual({ bytes, attempt: writer.token });
	expect(await cleanup.pending()).toEqual([item]);
	expect(await Bun.file(`${f.db.directory}/original-${row.revision}`).exists()).toBeFalse();
	await cleanup.finish(item, signal);
	expect(await charged()).toBeUndefined();
	expect(await read()).toMatchObject({
		available: 0,
		outcome: "unavailable",
		hold: null,
		due: null,
		rank: null,
		tries: 2,
	});
	expect(h.timers.size).toBe(0);
});

test.each(["listing withdrawal", "temporary key failure"])(
	"%s during release settles locally without a second unlink or sync",
	async (fault) => {
		await using f = await openDelivery();
		const { h, prior, read, charged, cleanup, item } = await timed(f);
		if (fault === "listing withdrawal")
			await f.db.use((db) =>
				db.run(
					sql`CREATE TRIGGER unlist AFTER DELETE ON gallery_staging BEGIN DELETE FROM provider_inventory; END`,
				),
			);
		let syncs = 0;
		let keyFailed = false;
		const open = fs.open;
		using _sync = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
			if (path === f.db.directory) syncs++;
			if (
				fault === "temporary key failure" &&
				syncs &&
				path === `${f.db.directory}/${providerKeyFilename}`
			) {
				keyFailed = true;
				throw Object.assign(Error("busy"), { code: "EMFILE" });
			}
			return open(path, ...args);
		});
		await cleanup.finish(item, signal);
		expect(syncs).toBe(1);
		expect(keyFailed).toBe(fault === "temporary key failure");
		expect(await cleanup.pending()).toBeEmpty();
		expect(await charged()).toBeUndefined();
		expect(await read()).toMatchObject({
			original: prior.revision,
			tries: 2,
			due: null,
			hold: "failed",
			rank: null,
		});
		expect(h.timers.size).toBe(0);
	},
);

test.each(["persistent", "post-write"])(
	"temporary key read failure (%s) keeps a verified replacement pending until local recheck",
	async (mode) => {
		await using f = await openDelivery();
		const { h, row, verify, read } = await pendingReplacement(f, frame);
		const before = await read();
		const open = fs.open;
		let reads = 0;
		{
			using _busy = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
				if (
					path === `${f.db.directory}/${providerKeyFilename}` &&
					(mode === "persistent" || ++reads === 2)
				)
					throw Object.assign(Error(String(path)), { code: "EMFILE" });
				return open(path, ...args);
			});
			const fault = await verify.finish(row, signal).catch((error: unknown) => error);
			expect(fault).toBeInstanceOf(TemporaryProviderKeyError);
			expect(String(fault)).toContain("temporarily unavailable");
			expect(String(fault)).not.toContain(f.db.directory);
			expect(fault).not.toHaveProperty("cause");
			expect(await verify.pending()).toEqual([row]);
			expect(await read()).toEqual(before);
		}
		await verify.finish(row, signal);
		expect(await read()).toMatchObject({ original: row.revision, outcome: "saved" });
		expect(h.controls.reads).toHaveLength(1);
	},
);

test("terminal cleanup preserves a restored replacement after both copies were lost", async () => {
	await using f = await openDelivery();
	const { h, prior, row, verify, charged, writer } = await pendingReplacement(f, frame);
	const path = `${f.db.directory}/original-${row.revision}`;
	await fs.unlink(prior.path);
	await fs.unlink(path);
	await verify.finish(row, signal);
	const cleanup = h.tracker.retirements();
	const [displaced] = await cleanup.pending();
	await fs.writeFile(path, frame);
	await expect(cleanup.finish(displaced, signal)).rejects.toThrow("Displaced pair file restored");
	expect(await fs.readFile(path)).toEqual(frame);
	expect(await charged()).toEqual({ bytes, attempt: writer.token });
});

test("terminal cleanup retries sync after unlink without removing a poster linked to the survivor", async () => {
	await using f = await openDelivery();
	const { h, prior, row, verify, charged, writer } = await pendingReplacement(f, clip, models[1]);
	await verify.finish(row, signal);
	const cleanup = h.tracker.retirements();
	const [displaced] = await cleanup.pending();
	{
		using _sync = spyOn(fs, "open").mockRejectedValueOnce(Error("directory sync failed"));
		await expect(cleanup.finish(displaced, signal)).rejects.toThrow("directory sync failed");
	}
	expect(await Bun.file(prior.path).exists()).toBeFalse();
	expect(await charged()).toEqual({ bytes, attempt: writer.token });
	const poster = `${f.db.directory}/pair-poster-${prior.revision}`;
	await fs.link(`${f.db.directory}/original-${row.revision}`, poster);
	await expect(cleanup.finish(displaced, signal)).rejects.toThrow("Pair files share an identity");
	expect(await fs.readFile(poster)).toEqual(clip);
	expect(await cleanup.pending()).toEqual([displaced]);
	await fs.unlink(poster);
	using opened = spyOn(fs, "open");
	await cleanup.finish(displaced, signal);
	expect(opened).toHaveBeenCalledWith(f.db.directory, "r");
	expect(await charged()).toBeUndefined();
	expect(await cleanup.pending()).toBeEmpty();
});

test("a file that appears after an absence check survives the final unlink guard", async () => {
	await using f = await openDelivery();
	const revision = "1234567890abcdef1234567890abcdef";
	const path = `${f.db.directory}/original-${revision}`;
	const pinned = new Map([[path, null]]);
	await fs.writeFile(path, frame);
	const unlink = pairUnlinker(f.db.directory);
	await expect(unlink([{ position: 2, revision }], () => true, pinned)).rejects.toThrow(
		"Pair file changed",
	);
	expect(await fs.readFile(path)).toEqual(frame);
});

test("key withdrawal keeps the verified frame and charge until the prior is restored", async () => {
	await using f = await openDelivery();
	const { h, prior, row, verify, read, charged, body, writer } = await pendingReplacement(f, frame);
	await f.db.use((db) => db.run(sql`DELETE FROM provider_credential WHERE provider='toapis'`));
	await verify.finish(row, signal);
	const cleanup = h.tracker.retirements();
	const [displaced] = await cleanup.pending();
	const path = `${f.db.directory}/original-${row.revision}`;
	await fs.unlink(prior.path);
	await expect(cleanup.finish(displaced, signal)).rejects.toThrow("Pair survivor missing");
	await fs.writeFile(prior.path, new Uint8Array(body.length));
	await expect(cleanup.finish(displaced, signal)).rejects.toThrow("Pair survivor changed");
	expect(await fs.readFile(path)).toEqual(frame);
	expect(await charged()).toEqual({ bytes, attempt: writer.token });
	await fs.writeFile(prior.path, body);
	await cleanup.finish(displaced, signal);
	expect(await Bun.file(path).exists()).toBeFalse();
	expect(await read()).toMatchObject({
		original: prior.revision,
		outcome: "damaged",
		hold: "failed",
		rank: null,
	});
	expect(await charged()).toBeUndefined();
});

test("a competing verifier cannot lose the rejected frame's timed retry or release its charge", async () => {
	await using f = await openDelivery();
	const { h, verify, prior, row, writer, read, charged, slot } = await pendingReplacement(f);
	const other = h.tracker.verification(createSlots(1));
	const replies = await Promise.allSettled([verify.finish(row, signal), other.finish(row, signal)]);
	expect(replies.filter((r) => r.status === "fulfilled")).toHaveLength(1);
	const classifiedAt = h.clock();
	const timed = await read();
	expect(timed).toMatchObject({
		original: prior.revision,
		tries: 2,
		hold: "failed",
		due: null,
		retirement: {
			kind: "rejected",
			revision: row.revision,
			classifiedAt,
			retryDue: classifiedAt + 120_000,
		},
	});
	expect(h.tracker.ready(h.row, slot, h.clock())).toBeFalse();
	expect(h.timers.size).toBe(1);
	expect(await h.store.expirePairStaged(h.row.id, classifiedAt - 1)).toBe(0);
	expect(await read()).toEqual(timed);
	expect(await h.tracker.retirements().pending()).toBeEmpty();
	expect(await h.store.expirePairStaged(h.row.id, now + 300_000)).toBe(1);
	expect((await read()).retirement).not.toHaveProperty("retryDue");
	expect(await h.tracker.retirements().pending()).toBeEmpty();
	expect(await charged()).toEqual({ bytes, attempt: writer.token });
	const unlink = mock(async () => {});
	await discardSeedanceCapture(f.db, "0123456789abcdef0123456789abcdef", unlink);
	expect(unlink).toHaveBeenCalledTimes(1);
});

test("a lost reply after promotion still releases the private source", async () => {
	await using f = await openDelivery();
	const { h, row, verify, read } = await pendingReplacement(f, frame);
	const use = f.db.use;
	let lost = false;
	{
		using _drop = spyOn(f.db, "use").mockImplementation(async (work) => {
			const result = await use(work);
			if (!lost && (await use((db) => db.get(sql`SELECT 1 FROM gallery_original_removal`)))) {
				lost = true;
				throw Error("lost reply");
			}
			return result;
		});
		await expect(verify.finish(row, signal)).rejects.toThrow("lost reply");
	}
	expect(h.timers.size).toBe(0);
	expect(await read()).toMatchObject({ original: row.revision, outcome: "saved" });
});

test("a hard link blocks verification until the prior is restored as a separate file", async () => {
	await using f = await openDelivery();
	const { prior, body, row, verify, read } = await pendingReplacement(f);
	await fs.unlink(prior.path);
	await fs.link(`${f.db.directory}/original-${row.revision}`, prior.path);
	await expect(verify.finish(row, signal)).rejects.toThrow("Pair file changed");
	expect(await verify.pending()).toEqual([row]);

	const copy = `${prior.path}.new`;
	await fs.writeFile(copy, body);
	await fs.rename(copy, prior.path);
	const restored = integrity.fileIdentity(await fs.lstat(prior.path, { bigint: true }));
	expect(restored).not.toBe(prior.file_identity);
	await verify.finish(row, signal);
	expect(await read()).toMatchObject({
		original: prior.revision,
		file_identity: restored,
		retirement: { kind: "rejected" },
	});
});

test("a listing withdrawn during a timed decision spends only one try and keeps no link", async () => {
	await using f = await openDelivery();
	const { h, row, verify, read } = await pendingReplacement(f);
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER unlist AFTER UPDATE OF details ON gallery_pair_member
		WHEN json_extract(NEW.details,'$.retirement.retryDue') IS NOT NULL BEGIN DELETE FROM provider_inventory; END`),
	);
	await verify.finish(row, signal);
	const result = await read();
	expect(result).toMatchObject({ tries: 2, hold: "failed", retirement: { kind: "rejected" } });
	expect(result.retirement).not.toHaveProperty("retryDue");
	expect(h.timers.size).toBe(0);
});

test.each([
	["prior missing", "saved", "promoted"],
	["both missing", "unavailable", "rejected"],
	["both present", "damaged", "rejected"],
] as const)(
	"without the original key, decide from the surviving files (%s)",
	async (files, outcome, kind) => {
		await using f = await openDelivery();
		const { row, verify, read, prior, h } = await pendingReplacement(f, frame);
		await f.db.use((db) => db.run(sql`DELETE FROM provider_credential WHERE provider='toapis'`));
		if (files !== "both present") await fs.unlink(prior.path);
		if (files === "both missing") await fs.unlink(`${f.db.directory}/original-${row.revision}`);
		await verify.finish(row, signal);
		const result = await read();
		expect(result).toMatchObject({
			tries: 1,
			available: Number(files !== "both missing"),
			outcome,
			hold: files === "both present" ? "failed" : null,
			original: kind === "promoted" ? row.revision : prior.revision,
			retirement: { kind },
		});
		expect(h.timers.size).toBe(0);
	},
);

test("a short replacement retries the same private source once with a new writer", async () => {
	await using f = await openDelivery();
	const { h, slot, calls, charged, save, finish } = await damaged(f);
	await save(1);
	await finish(1);
	const transport: Transport = {
		resolve: async () => "93.184.216.34",
		async request(url) {
			calls.push(url.pathname);
			return calls.length === 3
				? new Response(frame.subarray(0, -1), {
						headers: { "content-length": String(frame.length) },
					})
				: new Response(frame);
		},
	};
	const writer = await h.take(slot, h.tracker.claimReplacement);
	expect(await h.tracker.capture(writer, transport)).toBe("failed");
	expect(await charged()).toEqual({ bytes: 0, attempt: null });
	h.controls.time += 120_000;
	const retry = await h.take({ ...slot, tries: 2, due: h.clock() }, h.tracker.claimReplacement);
	expect(retry.token).not.toBe(writer.token);
	expect(await h.tracker.capture(retry, transport)).toBe("saved");
	expect(calls).toEqual(["/frame", "/clip", "/frame", "/frame"]);
	expect(h.timers.size).toBe(0);
	expect(await charged()).toEqual({ bytes, attempt: retry.token });
	expect(h.controls.reads).toHaveLength(1);
});

test.each(["prior", "candidate"])(
	"a write that changes the %s rolls back only its own file and charge",
	async (changed) => {
		await using f = await openDelivery();
		const { h, slot, prior, body, charged, videoWriter } = await damaged(f);
		const writer = await h.take(slot, h.tracker.claimReplacement);
		const transport: Transport = {
			resolve: async () => "93.184.216.34",
			request: async (url) => new Response(url.pathname === "/clip" ? clip : frame),
		};
		const sibling = changed === "candidate";
		if (sibling) expect(await h.tracker.capture(writer, transport)).toBe("saved");
		const before = await fs.readdir(f.db.directory);
		await f.db.use((db) =>
			db.run(
				sql.raw(`CREATE TRIGGER change_size AFTER INSERT ON gallery_original BEGIN
		UPDATE gallery_original SET size=size-1 WHERE position=2 AND candidate=${Number(sibling)}; END`),
			),
		);
		expect(await h.tracker.capture(sibling ? videoWriter : writer, transport)).toBe("fenced");
		expect((await fs.readdir(f.db.directory)).sort()).toEqual(before.sort());
		expect(await fs.readFile(prior.path)).toEqual(body);
		if (sibling) {
			expect(await charged()).toEqual({ bytes, attempt: writer.token });
			expect(h.permits.size).toBe(0);
		} else {
			expect(await charged()).toEqual({ bytes: 0, attempt: null });
			videoWriter.releaseWriter();
			expect(await h.release(videoWriter)).toBeTrue();
		}
	},
);

test.each(models)(
	"%s rolls back a linked sibling while a damaged original waits for replacement",
	async (model) => {
		await using f = await openDelivery();
		const { h, slot, prior, body, imageWriter, videoWriter } = await damaged(f, model);
		const writer = slot.position === 1 ? imageWriter : videoWriter;
		const result = await h.tracker.capture(writer, {
			resolve: async () => "93.184.216.34",
			async request() {
				await f.db.use((db) => db.run(sql`UPDATE provider_inventory SET models='[]'`));
				return new Response(writer.position === 1 ? clip : frame);
			},
		});
		expect(result).toBe("fenced");
		expect(
			(await fs.readdir(f.db.directory)).filter((name) => name.startsWith("original-")),
		).toEqual([`original-${prior.revision}`]);
		expect(await fs.readFile(prior.path)).toEqual(body);
		expect(h.permits.size).toBe(0);
		expect(
			await f.db.use((db) =>
				db.all(sql`SELECT position FROM gallery_staging WHERE bytes<>0 OR attempt IS NOT NULL`),
			),
		).toBeEmpty();
		const ordinary = originalRecords(f.db);
		await expect(
			ordinary.discard("0123456789abcdef0123456789abcdef", async () => {}),
		).rejects.toThrow("Uncertain revision ownership");
		expect((await ordinary.pairRemovals()).reservations).toBeUndefined();
	},
);

test("Seedance rollback keeps the file when an expired replacement still names its prior", async () => {
	await using f = await openDelivery();
	const { h, slot, prior, charged } = await damaged(f);
	const cutoff = now + 300_000;
	await h.store.expirePairStaged(h.row.id, cutoff);
	expect(await charged()).toBeUndefined();
	const stale = JSON.stringify({ retryUntil: cutoff, previousRevision: prior.revision });
	await f.db.use((db) =>
		db.run(sql`UPDATE gallery_pair_member SET details=${stale} WHERE position=${slot.position}`),
	);
	const unlink = mock(async () => {});
	await expect(
		discardSeedanceCapture(f.db, "0123456789abcdef0123456789abcdef", unlink),
	).rejects.toThrow("Uncertain revision ownership");
	expect(unlink).not.toHaveBeenCalled();
});

test("Seedance rollback refuses a staged candidate with no previous revision", async () => {
	await using f = await openDelivery();
	const { h, slot } = await damaged(f);
	const writer = await h.take(slot, h.tracker.claimReplacement);
	expect(
		await h.tracker.capture(writer, {
			resolve: async () => "93.184.216.34",
			request: async () => new Response(frame),
		}),
	).toBe("saved");
	await f.db.use((db) =>
		db.run(sql`UPDATE gallery_pair_member SET details=json_remove(details,'$.previousRevision')
			WHERE job_id=${h.row.id} AND position=${slot.position}`),
	);
	const unlink = mock(async () => {});
	await expect(
		discardSeedanceCapture(f.db, "0123456789abcdef0123456789abcdef", unlink),
	).rejects.toThrow("Uncertain revision ownership");
	expect(unlink).not.toHaveBeenCalled();
});

test.each(models)(
	"%s leaves the winning replacement claim intact after a stale scan",
	async (model) => {
		await using f = await openDelivery();
		const { h, slot } = await damaged(f, model);
		const { claimReplacement } = h.tracker;
		const use = f.db.use;
		let winner: Awaited<ReturnType<typeof h.take>> | undefined;
		// Claim after the first caller scans the prior but before it can inspect the file.
		using _race = spyOn(f.db, "use").mockImplementationOnce(async (work) => {
			const rows = await use(work);
			winner = await h.take(slot, claimReplacement);
			return rows;
		});
		expect(await h.reserve(slot, undefined, claimReplacement)).toBeUndefined();
		if (!winner) throw Error("Missing competing writer");
		expect(
			await h.tracker.capture(winner, {
				resolve: async () => "93.184.216.34",
				request: async () => new Response(slot.position === 1 ? clip : frame),
			}),
		).toBe("saved");
	},
);

test.each(models)(
	"%s inspects the damaged original before reserving a replacement",
	async (model) => {
		await using f = await openDelivery();
		const { h, save, finish, slot, prior, body, rank, charged } = await damaged(f, model);
		const { claimReplacement } = h.tracker;
		const sibling = slot.position === 1 ? 2 : 1;
		await fs.rename(prior.path, `${prior.path}.old`);
		await fs.writeFile(prior.path, body);
		const writer = await h.take(slot, claimReplacement);
		expect(await charged()).toEqual({ bytes, attempt: writer.token });
		await save(sibling);
		await finish(sibling);
		expect((await states(f))[sibling - 1]).toMatchObject({ outcome: "saved" });
		expect(await h.check(writer)).toBeTrue();
		writer.releaseWriter();
		expect(await h.release(writer)).toBeTrue();
		expect(await h.slots()).toEqual([rank]);
		const second = await h.take(slot, claimReplacement);
		// The same bytes in a separately captured file still await a survivor decision.
		expect(
			await h.tracker.capture(second, {
				resolve: async () => "93.184.216.34",
				request: async () => new Response(body),
			}),
		).toBe("saved");
		expect(h.permits.size).toBe(0);
		expect(await charged()).toEqual({ bytes, attempt: second.token });
		expect(h.tracker.ready(h.row, slot, h.clock())).toBeFalse();
		expect(h.controls.posts).toBe(1);
		expect(h.controls.reads).toHaveLength(1);
	},
);

test.each([
	[undefined, "deferred", 2],
	["close", "released", 1],
	["disk", "held", 1],
	["destination", "held", 2],
] as const)(
	"a replacement stopped without cleanup (%s) releases its charge",
	async (reason, kind, tries) => {
		await using f = await openDelivery();
		const { h, slot, prior, charged } = await damaged(f);
		const writer = await h.take(slot, h.tracker.claimReplacement);
		writer.releaseWriter();
		expect((await h.store.settlePairStaged(writer, h.clock, reason)).kind).toBe(kind);
		const held = kind === "held";
		const member = await f.db.use((db) =>
			db.get(sql`SELECT tries,json_extract(details,'$.previousRevision') AS prior
			FROM gallery_pair_member WHERE job_id=${h.row.id} AND position=${slot.position}`),
		);
		expect(member).toEqual({ tries, prior: held ? null : prior.revision });
		expect((await charged()) ?? null).toEqual(held ? null : { bytes: 0, attempt: null });
	},
);

test("ambiguous or ignored binding removal keeps the replacement charge", async () => {
	await using f = await openDelivery();
	const { h, slot, charged } = await damaged(f, models[1]);
	const writer = await h.take(slot, h.tracker.claimReplacement);
	writer.releaseWriter();
	expect(await h.store.settlePairStaged(writer, h.clock, "disk", true)).toEqual({ kind: "held" });
	const details = (value: ReturnType<typeof sql>) =>
		f.db.use((db) => db.run(sql`UPDATE gallery_pair_member SET details=${value} WHERE position=1`));
	await details(
		sql`replace(details,'"previousRevision":','"previousRevision":"wrong","previousRevision":')`,
	);
	expect(await h.store.reconcilePairCleanup(writer)).toBeFalse();
	expect(await charged()).toEqual({ bytes, attempt: writer.token });
	await details(sql`json_remove(details,'$.previousRevision')`);
	await f.db.use((db) =>
		db.run(
			sql`CREATE TRIGGER skip_binding BEFORE UPDATE OF details ON gallery_pair_member BEGIN SELECT RAISE(IGNORE); END`,
		),
	);
	await expect(h.store.reconcilePairCleanup(writer)).rejects.toThrow(
		"Pair cleanup binding was not released",
	);
	expect(await charged()).toEqual({ bytes, attempt: writer.token });
	await f.db.use((db) => db.run(sql`DROP TRIGGER skip_binding`));
	expect(await h.store.reconcilePairCleanup(writer)).toBeTrue();
});

test("a cancelled replacement cannot inspect a missing original until cleanup finishes", async () => {
	await using f = await openDelivery();
	const { h, slot, rank, prior, save, finish } = await damaged(f);
	const { claimReplacement } = h.tracker;
	const writer = await h.take(slot, claimReplacement);
	writer.releaseWriter();
	expect(await h.store.settlePairStaged(writer, h.clock, "close", true)).toEqual({
		kind: "released",
	});
	await fs.rm(prior.path);
	expect(await h.reserve(slot, undefined, claimReplacement)).toBeUndefined();
	expect((await h.slots()).at(-1)).toEqual(rank);
	expect(h.tracker.ready(h.row, slot, h.clock())).toBeTrue();
	await save(1);
	await finish(1);
	expect(
		await h.store.reconcilePairCleanup({ ...writer, previousRevision: undefined }),
	).toBeFalse();
	expect(await h.store.reconcilePairCleanup(writer)).toBeTrue();
	expect(await h.reserve(slot, undefined, claimReplacement)).toBeUndefined();
	expect(await h.slots()).toBeEmpty();
	expect(await states(f)).toMatchObject([
		{ outcome: "saved" },
		{ outcome: "unavailable", tries: 1, available: 0 },
	]);
});

test.each(["shortage", "expiry", "local loss"] as const)(
	"a failed replacement keeps its exact charge until sync after %s",
	async (stop) => {
		await using f = await openDelivery();
		const { h, slot, prior, body, save, finish, charged } = await damaged(f, models[1]);
		const writer = await h.take(slot, h.tracker.claimReplacement);
		writer.releaseWriter();
		expect(
			await h.store.settlePairStaged({ ...writer, previousRevision: "other" }, h.clock),
		).toEqual({ kind: "fenced" });
		expect(await h.store.settlePairStaged(writer, h.clock, undefined, true)).toEqual({
			kind: "deferred",
			due: h.clock() + 120_000,
			tries: 2,
			settledAt: h.clock(),
		});
		if (stop === "shortage")
			expect(await h.store.reconcilePairCleanup(writer, "shortage")).toBeTrue();
		else if (stop === "expiry")
			expect(await h.store.expirePairStaged(h.row.id, now + 300_000)).toBe(1);
		else {
			const records = seedancePairOriginals(f.db, () => true);
			const [row] = await records.scan("prior");
			await fs.rm(prior.path);
			await inspectPairFile(f.db, records, row);
		}
		expect(await charged()).toEqual({ bytes, attempt: writer.token });
		await save(2);
		await finish(2);
		expect((await states(f))[1]).toMatchObject({ outcome: "saved" });
		h.controls.enabled = false;
		expect(await h.store.reconcilePairCleanup(writer)).toBeTrue();
		expect(await h.store.reconcilePairCleanup(writer)).toBeFalse();
		expect(await h.slots()).toBeEmpty();
		expect((await states(f))[0]).toMatchObject({
			tries: 2,
			classification: "damaged",
			...(stop === "local loss"
				? { outcome: "unavailable", available: 0, hold: null }
				: { outcome: "damaged", available: 1, hold: "failed" }),
		});
		if (stop !== "local loss") expect(await fs.readFile(prior.path)).toEqual(body);
		let discarded = false;
		await originalRecords(f.db).discard("0123456789abcdef0123456789abcdef", async () => {
			discarded = true;
		});
		expect(discarded).toBeTrue();
		expect(h.controls.posts).toBe(1);
		expect(h.controls.reads).toHaveLength(1);
	},
);

test.each(["different bytes", "removed during claim"])(
	"replacement refuses a lost original (%s)",
	async (mode) => {
		await using f = await openDelivery();
		const { h, slot, rank, prior, body, save, finish } = await damaged(f);
		const { claimReplacement } = h.tracker;
		if (mode === "different bytes") await fs.writeFile(prior.path, new Uint8Array(body.length));
		else
			expect(await h.reserve(slot, () => unlinkSync(prior.path), claimReplacement)).toBe("refresh");
		expect(
			await h.reserve({ ...slot, rank: slot.rank + 1 }, undefined, claimReplacement),
		).toBeUndefined();
		expect((await h.slots()).at(-1)).toEqual(rank);
		expect(h.tracker.ready(h.row, slot, h.clock())).toBeTrue();
		expect(await h.reserve(slot, undefined, claimReplacement)).toBeUndefined();
		expect(await h.slots()).toEqual([h.pending[1]]);
		expect(h.tracker.ready(h.row, slot, h.clock())).toBeFalse();
		expect((await states(f))[0]).toMatchObject({
			position: 2,
			outcome: "unavailable",
			tries: 1,
			available: 0,
		});
		await save(1);
		await finish(1);
		expect(h.permits.size).toBe(0);
		expect(h.timers.size).toBe(0);
	},
);

test("a transient rehash error preserves the replacement rank, tries and private link", async () => {
	await using f = await openDelivery();
	const { h, slot, rank, prior, body } = await damaged(f);
	await fs.rename(prior.path, `${prior.path}.old`);
	await fs.writeFile(prior.path, body);
	using _inspection = spyOn(integrity, "checkMember").mockRejectedValueOnce(Error("read failed"));
	const { claimReplacement } = h.tracker;
	await expect(h.reserve(slot, undefined, claimReplacement)).rejects.toThrow("read failed");
	expect((await h.slots()).at(-1)).toEqual(rank);
	expect(h.tracker.ready(h.row, slot, h.clock())).toBeTrue();
	const writer = await h.take(slot, claimReplacement);
	writer.releaseWriter();
	expect(await h.release(writer)).toBeTrue();
});

test.each(["member", "file"])(
	"replacement takes no writer permit when the %s changes after inspection",
	async (change) => {
		await using f = await openDelivery();
		const { h, slot, rank, prior } = await damaged(f);
		const stat = integrity.memberStat;
		using _inspection = spyOn(integrity, "memberStat").mockImplementationOnce(async (path) => {
			const inspected = await stat(path);
			if (change === "file") await fs.unlink(prior.path);
			else
				await f.db.use((db) =>
					db.run(sql`UPDATE gallery_pair_member SET details=json_set(details,'$.retryUntil',${now + 200_000})
						WHERE position=${slot.position}`),
				);
			return inspected;
		});
		const reserved = mock();
		const result = await h.reserve(slot, reserved, h.tracker.claimReplacement);
		expect(reserved).not.toHaveBeenCalled();
		expect(result).toBe(change === "file" ? "refresh" : undefined);
		expect((await h.slots()).at(-1)).toEqual(rank);
	},
);

test.each(models)(
	"%s verifies one capture while its sibling is claimed, then the other offline",
	async (model) => {
		await using f = await openDelivery();
		const { h, calls, save, verify, happyWan, finish } = await setup(f, model);
		const first = model === models[0] ? 2 : 1;
		const next = first === 1 ? 2 : 1;
		await save(first);
		expect(await happyWan.pending()).toBeEmpty();
		const pending = await verify.pending();
		expect(pending.map((row) => row.position)).toEqual([first]);
		await expect(happyWan.finish(pending[0], signal)).rejects.toThrow("Stale pair original");
		const firstTime = h.clock();
		await verify.finish(pending[0], signal);
		expect(await states(f)).toMatchObject([
			{ position: first, outcome: "saved", saved_at: firstTime },
		]);

		await save(next);
		await providerStore(f.db).remove("toapis");
		await f.db.use(async (db) => {
			await db.run(sql`DELETE FROM provider_inventory`);
			await db.run(sql`UPDATE image_job SET pause_reason='authorization'`);
		});
		h.controls.time = now + 300_001;
		await finish(next);
		const store = originalStorage(f.db);
		const originals = await store.list(h.row.id);
		expect(originals).toHaveLength(2);
		for (const { position, digest, path } of originals) {
			const body = position === 1 ? clip : frame;
			expect(digest).toBe(createHash("sha256").update(body).digest("hex"));
			expect(await fs.readFile(path)).toEqual(body);
		}
		const saved = (position: 1 | 2) => ({
			position,
			outcome: "saved",
			classification: "verified",
			tries: 0,
			revision: originals[position - 1].revision,
			saved_at: position === first ? firstTime : h.clock(),
		});
		expect(await states(f)).toMatchObject([
			{ ...saved(1), width: 96, height: 64, duration_ms: 16_000 },
			{ ...saved(2), width: 16, height: 8, duration_ms: null },
		]);
		expect(await verify.pending()).toBeEmpty();
		expect(await store.pending()).toBeEmpty();
		expect(await h.slots()).toBeEmpty();
		expect(await f.db.use((db) => db.all(sql`SELECT * FROM gallery_image`))).toBeEmpty();
		expect(calls).toEqual(first === 1 ? ["/clip", "/frame"] : ["/frame", "/clip"]);
		expect(h.controls.posts).toBe(1);
		expect(h.controls.reads).toHaveLength(1);
	},
);

test("Seedance cannot scan or finish a HappyWan capture", async () => {
	await using f = await openDelivery();
	const { h, save, verify, slots } = await captured(f);
	try {
		await save(1);
		const [row] = await verify().pending();
		const seedance = seedancePairVerification(
			f.db,
			() => true,
			() => now,
			slots,
		);
		expect(await seedance.pending()).toBeEmpty();
		await expect(seedance.finish(row, signal)).rejects.toThrow("Stale pair original");
		expect(await verify().pending()).toEqual([row]);
	} finally {
		await h.jobs.close();
	}
});

test.each([
	[
		"16 seconds plus one tick",
		1,
		setField(clip, edit, 8, payload(clip, edit).readUInt32BE(8) + 1),
		"duration",
	],
	["HappyWan wide video", 1, shortClip, "dimensions"],
	["PNG", 2, png(), "profile"],
] as const)(
	"retains unsupported %s and verifies its sibling",
	async (_, position, body, reason) => {
		await using f = await openDelivery();
		const { h, save, finish } = await setup(f, models[position - 1]);
		const sibling = position === 1 ? 2 : 1;
		await save(position, body);
		await save(sibling);
		await finish(position);
		await finish(sibling);
		const results = await states(f);
		expect(results[position - 1]).toMatchObject({
			outcome: "unsupported",
			classification: "unsupported",
			reason,
			available: 1,
			hold: null,
			tries: 0,
			revision: null,
			saved_at: null,
		});
		expect(results[sibling - 1]).toMatchObject({ outcome: "saved", classification: "verified" });
		const originals = await originalStorage(f.db).list(h.row.id);
		expect(await fs.readFile(originals[position - 1].path)).toEqual(body);
		expect(await h.slots()).toBeEmpty();
		expect(h.timers.size).toBe(0);
	},
);

test.each(models)(
	"%s queues damage at the global tail while its sibling finishes",
	async (model) => {
		await using f = await openDelivery();
		const { h, calls, save, finish } = await setup(f, model);
		const first = model === models[0] ? 2 : 1;
		const sibling = first === 1 ? 2 : 1;
		const body = first === 1 ? clip.subarray(0, -1) : frame.subarray(0, -2);
		await save(first, body);
		const [prior] = await originalStorage(f.db).list(h.row.id);
		await stageOrdinary(f);
		const tail = await f.db.use((db) =>
			db.get<{ rank: number }>(sql`SELECT MAX(position) AS rank FROM gallery_staging`),
		);
		if (!tail) throw Error("No global rank");
		h.controls.time += 1000;
		await finish(first);
		expect(await states(f)).toMatchObject([
			{
				position: first,
				outcome: "damaged",
				classification: "damaged",
				available: 1,
				tries: 1,
				hold: null,
			},
		]);
		const retry = {
			position: first,
			generation: 1,
			cause: "completion",
			tries: 1,
			due: h.clock() + 30_000,
			rank: tail.rank + 1,
		} as const;
		const details = JSON.stringify({ retryUntil: now + 300_000, previousRevision: prior.revision });
		expect(
			await f.db.use((db) =>
				db.get(
					sql`SELECT m.details,s.bytes,s.attempt FROM gallery_pair_member m JOIN gallery_staging s ON s.job_id=m.job_id AND s.media_position=m.position WHERE m.position=${first}`,
				),
			),
		).toEqual({ details, bytes: 0, attempt: null });
		await save(sibling);
		await finish(sibling);
		expect((await states(f))[sibling - 1]).toMatchObject({ outcome: "saved" });
		expect(await h.slots()).toEqual([retry]);
		expect(await fs.readFile(prior.path)).toEqual(body);
		const slot = { ...retry, previousRevision: prior.revision };
		h.controls.time = retry.due;
		for (const change of [
			{ position: sibling },
			{ rank: slot.rank + 1 },
			{ due: slot.due + 1 },
			{ tries: 2 },
			{ previousRevision: "other" },
			{ generation: 2 },
			{ cause: "retry" },
		] as const)
			expect(h.tracker.ready(h.row, { ...slot, ...change }, h.clock())).toBeFalse();
		expect(h.tracker.ready({ ...h.row, task_id: "other" }, slot, h.clock())).toBeFalse();
		expect(h.tracker.ready(h.row, slot, h.clock())).toBeTrue();
		const unconditional = seedancePairWriters(
			f.db,
			() => true,
			() => true,
		);
		expect(await h.reserve(slot, undefined, unconditional.claimPairStaged)).toBeUndefined();
		const ordinary = saveIntentStore(f.db, () => true);
		expect(await h.reserve(slot, undefined, ordinary.claimPairStaged)).toBeUndefined();
		expect(await ordinary.stagedPairs(h.clock(), h.clock)).toBeEmpty();
		expect(h.permits.size).toBe(0);
		expect(await h.slots()).toEqual([retry]);
		h.controls.time = now + 300_000;
		expect(h.tracker.ready(h.row, slot, h.clock())).toBeFalse();
		expect(h.timers.size).toBe(0);
		expect(calls).toEqual(first === 1 ? ["/clip", "/frame"] : ["/frame", "/clip"]);
		expect(h.controls.posts).toBe(1);
		expect(h.controls.reads).toHaveLength(1);
	},
);

test.each([
	["missing key", sql`DELETE FROM provider_credential WHERE provider='toapis'`],
	[
		"unreadable key",
		sql`UPDATE provider_credential SET ciphertext=substr(ciphertext,1,length(ciphertext)-2) WHERE provider='toapis'`,
	],
	["stale listing", sql`UPDATE provider_inventory SET checked_at=${now - inventoryFreshMs}`],
	["wrong model", sql`UPDATE provider_inventory SET models='["seedance-2-mini"]'`],
	["pause", sql`UPDATE image_job SET pause_reason='authorization'`],
	["due at result expiry", sql`UPDATE image_job SET expires_at=${now + 35_000}`],
	[
		"due at member cutoff",
		sql`UPDATE gallery_pair_member SET details=json_set(details,'$.retryUntil',${now + 35_000}) WHERE position=2`,
	],
	[
		"shortened expiry during publication",
		sql`CREATE TRIGGER shorten AFTER UPDATE OF outcome ON gallery_pair_member
		WHEN NEW.due IS NOT NULL BEGIN UPDATE image_job SET expires_at=NEW.due; END`,
	],
	[
		"lost listing during publication",
		sql`CREATE TRIGGER unlist AFTER INSERT ON gallery_staging
		BEGIN DELETE FROM provider_inventory; END`,
	],
] as const)("damage stays local after %s", async (_, change) => {
	await using f = await openDelivery();
	const { h, save, finish } = await setup(f);
	await save(2, frame.subarray(0, -2));
	await save(1);
	await finish(1);
	await f.db.use((db) => db.run(change));
	await finish(2);
	expect((await states(f))[1]).toMatchObject({
		outcome: "damaged",
		available: 1,
		tries: 1,
		hold: "failed",
	});
	expect(await h.slots()).toBeEmpty();
	expect(h.timers.size).toBe(0);
});

test("clearing the private link during the final file check rolls back the retry rank", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await setup(f);
	await save(2, frame.subarray(0, -2));
	let checks = 0;
	const inspect = integrity.checkMember;
	using _inspection = spyOn(integrity, "checkMember").mockImplementation(async (...args) => {
		const file = await inspect(...args);
		if (!file) return file;
		return {
			...file,
			async unchanged() {
				const unchanged = await file.unchanged();
				// The third inspection follows the final authority read.
				if (++checks === 3) h.tracker.clear();
				return unchanged;
			},
		};
	});
	await finish(2);
	expect(await states(f)).toMatchObject([{ outcome: "damaged", hold: "failed" }]);
	expect(await h.slots()).toEqual([h.pending[1]]);
});

test.each(["member", "shared"])("damage retry shortens the %s link deadline", async (scope) => {
	await using f = await openDelivery();
	const { h, save, finish } = await setup(f);
	await save(2, frame.subarray(0, -2));
	const cutoff = now + 200_000;
	await f.db.use((db) =>
		db.run(
			scope === "member"
				? sql`UPDATE gallery_pair_member SET details=json_set(details,'$.retryUntil',${cutoff}) WHERE position=2`
				: sql`UPDATE image_job SET expires_at=${cutoff}`,
		),
	);
	await finish(2);
	expect(await h.slots()).toHaveLength(2);
	expect([...h.timers.values()]).toEqual([cutoff]);
	h.controls.time = cutoff;
	const [wake] = h.timers.keys();
	h.timers.delete(wake);
	await wake();
	expect(h.tracker.ready(h.row, h.pending[1], h.clock())).toBe(scope === "member");
});

test.each([
	"lost primary",
	"clock behind capture only at classification",
	"invalid clock",
	"due at private cutoff",
	"queue overflow",
	"local loss",
])("no damage retry after %s", async (mode) => {
	await using f = await openDelivery();
	const { h, save, finish } = await setup(f);
	await save(2, frame.subarray(0, -2));
	const [prior] = await originalStorage(f.db).list(h.row.id);
	if (mode === "lost primary") h.tracker.clear();
	if (mode === "clock behind capture only at classification") {
		let time = h.clock() - 1;
		Object.defineProperty(h.controls, "time", { get: () => time++ });
	}
	if (mode === "invalid clock") h.controls.time = NaN;
	if (mode === "local loss") await fs.rm(prior.path);
	if (mode === "queue overflow") {
		await stageOrdinary(f);
		await f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_staging SET position=${Number.MAX_SAFE_INTEGER} WHERE media_position=0`,
			),
		);
	}
	if (mode === "due at private cutoff") {
		await f.db.use(async (db) => {
			await db.run(sql`UPDATE image_job SET expires_at=${now + 400_000}`);
			await db.run(
				sql`UPDATE gallery_pair_member SET details=json_set(details,'$.retryUntil',${now + 400_000}) WHERE position=2`,
			);
		});
		h.controls.time = now + 270_000;
	}
	await finish(2);
	expect(await states(f)).toMatchObject([
		mode === "local loss"
			? { outcome: "unavailable", available: 0, tries: 0, hold: null }
			: { outcome: "damaged", available: 1, tries: 1, hold: "failed" },
	]);
	expect(await h.slots()).toEqual([h.pending[1]]);
});

test.each([1, 2])(
	"damage and earlier transfer failures share three tries (%i earlier failures)",
	async (failures) => {
		await using f = await openDelivery();
		const h = await completed(f);
		const resolve = async () => "93.184.216.34";
		let writer = await h.take(h.pending[0]);
		const sibling = await h.take(h.pending[1]);
		for (let i = 0; i < failures; i++) {
			expect(
				await h.tracker.capture(writer, {
					resolve,
					request: async () =>
						new Response(frame, { headers: { "content-length": String(frame.length + 1) } }),
				}),
			).toBe("failed");
			const [slot] = await h.slots();
			h.controls.time = slot.due;
			writer = await h.take(slot);
		}
		expect(
			await h.tracker.capture(writer, {
				resolve,
				request: async () => new Response(frame.subarray(0, -2)),
			}),
		).toBe("saved");
		const verify = h.tracker.verification(createSlots(1));
		const [row] = await verify.pending();
		await verify.finish(row, signal);
		expect(await states(f)).toMatchObject([
			{ outcome: "damaged", tries: failures + 1, hold: failures === 1 ? null : "failed" },
		]);
		const slots = await h.slots();
		if (failures === 1) {
			expect(slots[1]).toMatchObject({ position: 2, tries: 2, due: h.clock() + 120_000 });
			expect(
				h.tracker.ready(h.row, { ...slots[1], previousRevision: row.revision }, h.clock()),
			).toBeTrue();
			h.controls.time = slots[1].due;
			const replacement = await h.take(
				{ ...slots[1], previousRevision: row.revision },
				h.tracker.claimReplacement,
			);
			replacement.releaseWriter();
			expect(await h.store.settlePairStaged(replacement, h.clock, undefined, true)).toEqual({
				kind: "held",
			});
			expect(await h.store.reconcilePairCleanup(replacement)).toBeTrue();
			expect((await states(f))[0]).toMatchObject({ outcome: "damaged", tries: 3, hold: "failed" });
		}
		expect(await h.slots()).toEqual([h.pending[1]]);
		expect(await h.check(sibling)).toBeTrue();
		sibling.releaseWriter();
		expect(await h.release(sibling)).toBeTrue();
		const next = await h.take(h.pending[1]);
		expect(await h.tracker.capture(next, { resolve, request: async () => Response.error() })).toBe(
			"failed",
		);
		expect((await h.slots())[0]).toMatchObject({ position: 1, tries: 1, due: h.clock() + 30_000 });
	},
);

test("a failed retry insert keeps the primary for local reinspection", async () => {
	await using f = await openDelivery();
	const { h, save, finish, verify } = await setup(f);
	await save(2, frame.subarray(0, -2));
	const pending = await verify.pending();
	await f.db.use((db) =>
		db.run(
			sql`CREATE TRIGGER skip_retry BEFORE INSERT ON gallery_staging BEGIN SELECT RAISE(IGNORE); END`,
		),
	);
	await expect(finish(2)).rejects.toThrow("Pair retry was not staged");
	expect(await verify.pending()).toEqual(pending);
	expect(await h.slots()).toEqual([h.pending[1]]);
	await f.db.use((db) => db.run(sql`DROP TRIGGER skip_retry`));
	await finish(2);
	const [, retry] = await h.slots();
	expect(
		h.tracker.ready(h.row, { ...retry, previousRevision: pending[0].revision }, h.clock()),
	).toBeTrue();
	await save(1);
	h.controls.time = now + 300_000;
	await finish(1);
	expect((await states(f))[0]).toMatchObject({ outcome: "saved" });
	expect(await h.store.expirePairStaged(h.row.id, h.clock())).toBe(1);
	expect(await h.slots()).toBeEmpty();
	expect((await states(f))[1]).toMatchObject({ outcome: "damaged", tries: 1, hold: "failed" });
});

test("a charged candidate cannot share the damaged original’s file identity", async () => {
	await using f = await openDelivery();
	const { h, save, finish, verify, videoWriter } = await setup(f);
	await save(2, frame.subarray(0, -2));
	await finish(2);
	const [prior] = await originalStorage(f.db).list(h.row.id);
	const token = crypto.randomUUID();
	const revision = deliveryRevision(h.row, token, 2, prior.digest);
	await f.db.use(async (db) => {
		await db.run(sql`UPDATE gallery_pair_member SET due=NULL WHERE position=2`);
		await db.run(
			sql`UPDATE gallery_staging SET bytes=${bytes},attempt=${token} WHERE media_position=2`,
		);
		await db.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
			SELECT job_id,position,${revision},${token},kind,size,file_identity,digest,'pending',1,1 FROM gallery_original WHERE position=2`);
	});
	expect(await verify.pending()).toBeEmpty();
	expect(await h.check(videoWriter)).toBeFalse();
	videoWriter.releaseWriter();
	expect(await h.release(videoWriter)).toBeFalse();
});

test("a crossed prior, ordinary owner or later intent freezes a waiting pair", async () => {
	await using f = await openDelivery();
	const { h, save, finish, videoWriter } = await setup(f);
	await save(2, frame.subarray(0, -2));
	await finish(2);
	const [prior] = await originalStorage(f.db).list(h.row.id);
	await f.db.use((db) =>
		db.run(
			sql`UPDATE gallery_pair_member SET details=json_set(details,'$.previousRevision','other') WHERE position=2`,
		),
	);
	expect(await h.check(videoWriter)).toBeFalse();
	await f.db.use(async (db) => {
		await db.run(
			sql`UPDATE gallery_pair_member SET details=json_set(details,'$.previousRevision',${prior.revision}) WHERE position=2`,
		);
		await db.run(sql`INSERT INTO gallery_staging(job_id) SELECT id FROM image_job`);
	});
	expect(await h.check(videoWriter)).toBeFalse();
	await f.db.use((db) => db.run(sql`DELETE FROM gallery_staging WHERE media_position=0`));
	expect(await h.check(videoWriter)).toBeTrue();
	await f.db.use((db) => db.transaction((tx) => stagePairIntent(tx, h.row.id, { 1: 1, 2: 2 })));
	expect(await h.check(videoWriter)).toBeFalse();
	videoWriter.releaseWriter();
	expect(await h.release(videoWriter)).toBeFalse();
});

test("a truncated delivery spends one try and a missing local frame spends none", async () => {
	await using f = await openDelivery();
	const truncated = clip.subarray(0, -1);
	const { h, save, finish, verify } = await setup(f, models[1], false);
	await save(1, truncated);
	await save(2);
	const [video, still] = await originalStorage(f.db).list(h.row.id);
	await fs.rm(still.path);
	await finish(1);
	await finish(2);
	expect(await states(f)).toMatchObject([
		{
			outcome: "damaged",
			classification: "damaged",
			reason: "container",
			available: 1,
			hold: "failed",
			tries: 1,
			revision: null,
		},
		{ outcome: "unavailable", available: 0, hold: null, tries: 0, revision: null },
	]);
	expect(await fs.readFile(video.path)).toEqual(truncated);
	expect(await h.slots()).toBeEmpty();
	expect(await verify.pending()).toBeEmpty();
});

test("a broken task seal blocks a pending decode and withdrawal during decode leaves it pending", async () => {
	await using f = await openDelivery();
	const { h, save, verify, slots, finish } = await setup(f);
	await save(2);
	const [row] = await verify.pending();
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET contract=json_set(contract,'$.taskSeal','invalid')`),
	);
	const decode = image.verifyPositionedImage;
	{
		using decoder = spyOn(image, "verifyPositionedImage").mockImplementation(async (...args) => {
			expect(slots.held()).toBe(1);
			h.controls.enabled = false;
			return decode(...args);
		});
		expect(await verify.pending()).toBeEmpty();
		await expect(verify.finish(row, signal)).rejects.toThrow("Stale pair original");
		expect(decoder).not.toHaveBeenCalled();
		await f.db.use((db) => db.run(sql`UPDATE image_job SET contract=${h.row.contract}`));
		await expect(finish(2)).rejects.toThrow("Pair verification stopped");
		expect(decoder).toHaveBeenCalledTimes(1);
	}
	expect(slots.held()).toBe(0);
	h.controls.enabled = true;
	expect(await verify.pending()).toEqual([row]);
	await finish(2);
	expect(await states(f)).toMatchObject([{ outcome: "saved", classification: "verified" }]);
});

test("a seal change at publication rolls back the original classification", async () => {
	await using f = await openDelivery();
	const { save, verify, finish } = await setup(f, models[1]);
	await save(1);
	const pending = await verify.pending();
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER stop_save AFTER UPDATE OF outcome ON gallery_pair_member
        BEGIN UPDATE image_job SET contract=json_set(contract,'$.seal','invalid'); END`),
	);
	await expect(finish(1)).rejects.toThrow("Pair availability was not recorded");
	expect(await verify.pending()).toEqual(pending);
	await f.db.use((db) => db.run(sql`DROP TRIGGER stop_save`));
	await finish(1);
	expect(await states(f)).toMatchObject([{ outcome: "saved", classification: "verified" }]);
});
