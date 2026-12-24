import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { deliveryRevision } from "../../db/delivery-revision";
import { originalName, originalRecords } from "../../db/gallery-original";
import { stagingWriters } from "../../db/gallery-staging";
import { stagePairIntent } from "../../db/pair-intent.fixture";
import { reopenedPairs } from "../../db/pair-recovery";
import { pairRetirements } from "../../db/pair-retirement";
import { providerKeyFilename } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { setup } from "../jobs/pair-handoff.fixture";
import { capture } from "../queue/contracts/original-delivery";
import { keyNeeded } from "../queue/happywan-pair.fixture";
import { createAutoSave } from "./auto-save";
import { createGallery } from "./gallery";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, clip, frame, offlineGallery } from "./pair-verification.fixture";

test("ordinary startup and replacement cleanup preserve an unbound pair tombstone, even after losing both markers", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const revision = "c".repeat(32);
	const path = join(f.db.directory, originalName(revision));
	await writeFile(path, "retiring");
	await f.db.use(async (db) => {
		await db.run(sql`INSERT INTO gallery_original_removal VALUES(${h.id},${revision})`);
		await db.run(sql`UPDATE image_job SET binding='lost',contract=NULL WHERE id=${h.id}`);
	});
	await h.jobs.close();
	await f.restart();
	await originalStorage(f.db).retryRetired(h.id);
	await originalRecords(f.db).finishRemoval(revision);
	expect(
		await f.db.use((db) => db.all(sql`SELECT revision FROM gallery_original_removal`)),
	).toEqual([{ revision }]);
	expect(await readFile(path, "utf8")).toBe("retiring");
});

const charges = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(
			sql`SELECT m.position,m.generation,m.outcome,m.tries,m.due,m.hold,s.bytes,s.attempt,
				json_extract(m.details,'$.retirement.revision') AS retiring,
				json_extract(m.details,'$.retirement.retryDue') AS retry,
				json_extract(m.details,'$.previousRevision') AS prior
				FROM gallery_pair_member m LEFT JOIN gallery_staging s
				ON m.job_id=s.job_id AND m.position=s.media_position ORDER BY m.position`,
		),
	);

async function retiredFrame(f: DeliveryFixture, timed = false) {
	const h = await setup(f);
	await h.refresh();
	const frame = await h.claim(2);
	expect(
		await h.jobs.capturePair?.(frame, {
			resolve: async () => "93.184.216.34",
			request: async () => new Response(new Uint8Array([255, 216, 1])),
		}),
	).toBe("saved");
	const [prior] = await originalStorage(f.db).list(h.id);
	const token = crypto.randomUUID();
	const digest = createHash("sha256").update("rejected").digest("hex");
	const revision = deliveryRevision(frame.job, token, 2, digest);
	const path = join(f.db.directory, originalName(revision));
	await writeFile(path, "rejected");
	const retirement = {
		kind: "rejected",
		revision,
		attempt: token,
		digest,
		position: 2,
		generation: 1,
		role: "image",
		survivor: prior.revision,
		token,
		rank: 3,
		...(timed && {
			classifiedAt: h.controls.time,
			retryDue: h.controls.time + 120000,
			candidate: { size: 8, reason: "decode" as const },
		}),
	};
	await f.db.use(async (db) => {
		await db.run(sql`UPDATE gallery_original SET classification='damaged',reason='decode'`);
		await db.run(
			sql`UPDATE gallery_pair_member SET outcome='damaged',tries=2,hold='failed',details=${JSON.stringify({ retryUntil: h.controls.expiry, retirement })} WHERE position=2`,
		);
		await db.run(sql`INSERT INTO gallery_original_removal VALUES(${h.id},${revision})`);
		await db.run(
			sql`INSERT INTO gallery_staging(position,job_id,media_position,attempt,bytes) VALUES(3,${h.id},2,${token},${capture.bytes})`,
		);
	});
	return { h, retirement, path, prior };
}

test("delivery access grants no restart cleanup without a separate enabled permit", async () => {
	await using f = await openDelivery();
	const { h, retirement, path } = await retiredFrame(f);
	await h.jobs.close();
	await f.reopenInstallation();
	const gallery = createGallery(f.db, {
		offlinePair: { enabled: () => true, reading: () => false, now: () => h.controls.time },
	});
	await gallery.recover();
	await gallery.recover({ enabled: () => false, now: () => h.controls.time });
	expect(await readFile(path, "utf8")).toBe("rejected");
	expect((await charges(f))[1]).toMatchObject({ attempt: retirement.token, bytes: capture.bytes });
});

test("a rejected candidate costs staging but no growth, keeps the sibling claimable and must sync again after unlink", async () => {
	await using f = await openDelivery();
	const { h, retirement, path, prior } = await retiredFrame(f);
	expect(await readFile(path, "utf8")).toBe("rejected");
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	const store = originalStorage(f.db);
	const open = fs.open;
	{
		using _busy = spyOn(fs, "open").mockImplementation(async (p, ...args) => {
			if (p === f.db.directory) throw Error("sync busy");
			return open(p, ...args);
		});
		for (let pass = 0; pass < 2; pass++) {
			await store.recover(() => true);
			expect(await Bun.file(path).exists()).toBe(false);
			expect((await charges(f))[1]).toMatchObject({
				attempt: retirement.token,
				bytes: capture.bytes,
				tries: 2,
				retiring: retirement.revision,
			});
		}
	}
	const clip = await h.claim(1);
	expect(await h.saves.releasePairStaged(clip)).toBe(true);
	await h.jobs.close();
	await f.restart();
	await originalStorage(f.db).recover(() => true);
	expect((await charges(f))[1]).toMatchObject({
		attempt: null,
		bytes: null,
		tries: 2,
		retiring: null,
	});
	expect(await Bun.file(prior.path).exists()).toBe(true);
});

test("a crossed retirement does not authorize an unlink or release a physical reservation", async () => {
	await using f = await openDelivery();
	const { h, retirement, path, prior } = await retiredFrame(f);
	for (const invalid of [{ role: "video" }, { attempt: prior.writing_attempt }, { rank: 2 }]) {
		await f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: h.controls.expiry, retirement: { ...retirement, ...invalid } })} WHERE position=2`,
			),
		);
		await originalStorage(f.db).recover(() => true);
		expect(await f.db.use(stagingWriters)).toEqual([
			{ attempt: retirement.token, bytes: capture.bytes },
		]);
		expect(await Bun.file(path).exists()).toBe(true);
	}
	await h.jobs.close();
});

function startRetirement(
	f: DeliveryFixture,
	h: Awaited<ReturnType<typeof setup>>,
	response = () => new Response(null, { status: 503 }),
) {
	const { controls } = h;
	const tracker = h.jobs.pairWorker;
	if (!tracker) throw Error("missing tracker");
	const requested: string[] = [];
	const transport = {
		resolve: async () => "93.184.216.34",
		request: async (url: URL) => {
			requested.push(url.pathname);
			return response();
		},
	};
	const worker = createAutoSave(f.db, {
		now: () => controls.time,
		readForSave: async () => ({ kind: "failed" }),
		readability: providerStore(f.db).jobReadability,
		transport,
		offlinePair: { tracker, transport },
	});
	f.worker = worker;
	worker.start();
	return { worker, requested };
}

async function restartWithReplacement(f: DeliveryFixture, response: () => Response) {
	const truncated = frame.subarray(0, -2);
	const { h, save, finish } = await captured(f, undefined, truncated);
	const { controls, id } = h;
	for (const position of [2, 1] as const) {
		await save(position);
		await finish(position);
	}
	const [, prior] = await originalStorage(f.db).list(id);
	await f.db.use((db) =>
		db.transaction(async (tx) => {
			const details = { retryUntil: controls.expiry, previousRevision: prior.revision };
			await tx.run(
				sql`UPDATE gallery_pair_member SET tries=0,due=${controls.time},hold=NULL,details=${JSON.stringify(details)} WHERE position=2`,
			);
			await tx.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES(${id},2)`);
			await stagePairIntent(tx, id, { 1: 1, 2: 2 });
		}),
	);
	await h.reopen();
	// Restart with the first replacement captured but still awaiting classification.
	const tracker = h.jobs.pairWorker;
	if (!tracker) throw Error("missing tracker");
	const captureFrame = tracker.capture;
	using _defer = spyOn(tracker, "capture").mockImplementationOnce(async (...args) => {
		const result = await captureFrame(...args);
		controls.enabled = false;
		return result;
	});
	await startRetirement(f, h, response).worker.idle();
	expect((await charges(f))[1]).toMatchObject({
		generation: 2,
		tries: 0,
		due: null,
		bytes: capture.bytes,
	});
	// The clip is saved. Only displacing the damaged frame still needs the key.
	expect(await keyNeeded(f.db, controls.expiry - 1, true)).toBe(1);
	controls.enabled = true;
	await h.reopen();
	return { h, prior };
}

test("a temporary key failure after restart keeps the verified frame for local recheck", async () => {
	await using f = await openDelivery();
	const { h } = await restartWithReplacement(f, () => new Response(frame));
	const { controls } = h;
	const before = await charges(f);
	const reads = controls.reads;
	const open = fs.open;
	let busy = true;
	let faults = 0;
	using _busy = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		if (busy && path === join(f.db.directory, providerKeyFilename)) {
			faults++;
			throw Object.assign(Error(), { code: "EMFILE" });
		}
		return open(path, ...args);
	});
	const { worker, requested } = startRetirement(f, h);
	await worker.idle();
	expect(faults).toBeGreaterThanOrEqual(2);
	expect(await charges(f)).toEqual(before);
	expect(await keyNeeded(f.db, controls.expiry - 1, true)).toBe(1);
	busy = false;
	controls.time += 30000;
	worker.recheck();
	await worker.idle();
	expect((await charges(f))[1]).toMatchObject({ outcome: "saved", tries: 0, bytes: null });
	expect(controls.reads).toBe(reads);
	expect(requested).toBeEmpty();
	await h.jobs.close();
});

test("Retry on held damage rearms generation two after both timed retirements", async () => {
	await using f = await openDelivery();
	const truncated = frame.subarray(0, -2);
	let transfers = 0;
	const response = () => new Response(++transfers < 3 ? truncated : frame);
	const { h, prior } = await restartWithReplacement(f, response);
	const { controls } = h;
	const start = () => startRetirement(f, h, response).worker;
	const rm = fs.rm;
	let blocked = true;
	using _busy = spyOn(fs, "rm").mockImplementation(async (path, options) => {
		if (blocked && String(path).startsWith(`${f.db.directory}/original-`)) throw Error("busy");
		return rm(path, options);
	});
	let worker = start();
	for (const [tries, delay] of [
		[1, 30000],
		[2, 120000],
	] as const) {
		const due = controls.time + delay;
		const reads = controls.reads;
		await worker.idle();
		const held = { generation: 2, tries, due: null, hold: "failed", bytes: capture.bytes };
		expect((await charges(f))[1]).toMatchObject({ ...held, retry: due });
		expect(await keyNeeded(f.db, controls.time, true)).toBe(1);
		await h.reopen();
		expect(controls.reads).toBe(reads);
		blocked = false;
		worker = start();
		await worker.idle();
		const queued = { generation: 2, tries, due, hold: null, bytes: 0, retiring: null };
		expect((await charges(f))[1]).toMatchObject({ ...queued, prior: prior.revision });
		expect(controls.reads).toBe(reads + 1);
		expect(transfers).toBe(tries);
		blocked = tries === 1;
		controls.time = due;
		worker.recheck();
	}
	await worker.idle();
	expect(transfers).toBe(3);
	expect((await charges(f))[1]).toMatchObject({ outcome: "saved", tries: 2, bytes: null });
	expect(await keyNeeded(f.db, controls.time, true)).toBe(0);
	await h.jobs.close();
});

test.each([1, 2] as const)(
	"Download again can rearm a retirement only after the second try (%d spent)",
	async (tries) => {
		await using f = await openDelivery();
		const { h, retirement, path } = await retiredFrame(f, true);
		const { id, controls } = h;
		const due = controls.time + (tries === 1 ? 30000 : 120000);
		await f.db.use((db) =>
			db.transaction(async (tx) => {
				const details = JSON.stringify({
					retryUntil: controls.expiry,
					retirement: { ...retirement, generation: 4, retryDue: due },
				});
				await tx.run(
					sql`UPDATE gallery_pair_member SET tries=${tries},details=${details} WHERE position=2`,
				);
				await stagePairIntent(tx, id, { 1: 4, 2: 4 }, { 1: "download-again", 2: "download-again" });
			}),
		);
		await h.reopen();
		const detail = await offlineGallery(f, h).pairDetail?.(id, new AbortController().signal);
		if (detail?.jobs[1].status !== "damaged") throw Error("Missing damaged frame");
		expect(detail.jobs[1].replacement).toBe(tries === 2 ? "queued" : undefined);
		const rows = await reopenedPairs(f.db);
		expect(rows.some((m) => m.position === 2)).toBe(tries === 2);
		expect(rows.find((m) => m.position === 1)).toMatchObject({
			generation: 4,
			cause: "download-again",
		});
		const { worker } = startRetirement(f, h);
		await worker.idle();
		expect(controls.reads).toBe(2);
		expect(await Bun.file(path).exists()).toBeFalse();
		expect((await charges(f))[1]).toMatchObject({
			generation: 4,
			tries,
			due: tries === 2 ? due : null,
			hold: tries === 2 ? null : "failed",
			retiring: null,
		});
		await h.jobs.close();
	},
);

test("restart rearms at the pre-delete FIFO tail from the classification time before the single recovery read", async () => {
	await using f = await openDelivery();
	const { h, retirement } = await retiredFrame(f, true);
	const due = h.controls.time + 120000;

	await h.reopen();
	const row = () =>
		f.db.use((db) =>
			db.get(
				sql`SELECT m.tries,m.due,s.position AS rank,s.bytes FROM gallery_pair_member m LEFT JOIN gallery_staging s ON m.job_id=s.job_id AND m.position=s.media_position WHERE m.position=2`,
			),
		);
	expect(await row()).toMatchObject({
		tries: 2,
		due: null,
		rank: retirement.rank,
		bytes: capture.bytes,
	});
	expect(h.controls.reads).toBe(1);
	let atRead: unknown;
	h.controls.beforeReply = async () => {
		atRead = await row();
	};
	const { worker } = startRetirement(f, h);
	await worker.idle();
	expect(atRead).toMatchObject({ tries: 2, due, rank: retirement.rank + 1, bytes: 0 });
	expect(h.controls.reads).toBe(2);
	expect(await row()).toMatchObject({ tries: 2, due, rank: retirement.rank + 1, bytes: 0 });
	await h.jobs.close();
});

test("the pending clip spends the only read while frame retirement is blocked, and its snapshot survives delayed cleanup", async () => {
	await using f = await openDelivery();
	const { h, path } = await retiredFrame(f, true);
	const { controls } = h;

	let blocked = true;
	const rm = fs.rm;
	using _blocked = spyOn(fs, "rm").mockImplementation(async (p, options) => {
		if (blocked && p === path) throw Error("busy");
		return rm(p, options);
	});
	await h.reopen();
	const reading = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	controls.beforeReply = async () => {
		reading.resolve();
		await resume.promise;
	};
	const { worker, requested } = startRetirement(f, h);
	try {
		await reading.promise;
		blocked = false;
		controls.time += 30000;
		worker.recheck();
		await f.db.use((db) => db.get(sql`SELECT 1`));
		expect((await charges(f))[1]).toMatchObject({ bytes: capture.bytes, tries: 2 });
	} finally {
		resume.resolve();
	}
	await worker.idle();
	expect(controls.reads).toBe(2);
	expect(requested).toEqual(["/clip"]);
	expect((await charges(f))[1]).toMatchObject({ bytes: null, tries: 2, retiring: null });
	expect(
		await f.db.use((db) => db.get(sql`SELECT due,hold FROM gallery_pair_member WHERE position=2`)),
	).toEqual({ due: null, hold: "failed" });
	await h.jobs.close();
});

async function retiredFrameWithHeldClip(f: DeliveryFixture) {
	const { h, retirement } = await retiredFrame(f, true);
	const clip = await h.claim(1);
	clip.releaseWriter();
	expect(await h.saves.settlePairStaged(clip, () => h.controls.time, "destination")).toEqual({
		kind: "held",
	});
	return { h, retirement };
}

test("HappyWan hides and expires a queued replacement before its classification time", async () => {
	await using f = await openDelivery();
	const { h, retirement } = await retiredFrameWithHeldClip(f);
	try {
		const { pairDetail } = offlineGallery(f, h);
		const signal = new AbortController().signal;
		const frame = async () => (await pairDetail?.(h.id, signal))?.jobs[1];
		expect(await frame()).toMatchObject({ status: "damaged", replacement: "queued" });
		// A pending clip dated after rollback would block settlement of both files.
		h.controls.time -= 1;
		const rolledBack = await frame();
		expect(rolledBack).toMatchObject({ status: "damaged" });
		expect(rolledBack).not.toHaveProperty("replacement");
		expect(await h.saves.expirePairStaged(h.id, h.controls.time)).toBe(1);
		expect((await charges(f))[1]).toMatchObject({
			retiring: retirement.revision,
			retry: null,
			bytes: capture.bytes,
		});
	} finally {
		await h.jobs.close();
	}
});

test.each(["live", "invalid delay"])(
	"Refresh shortens Save only for a live retirement and expiry preserves cleanup (%s)",
	async (mode) => {
		await using f = await openDelivery();
		const { h, retirement } = await retiredFrameWithHeldClip(f);
		const { controls, id, saves } = h;
		const previous = controls.expiry;
		const due = controls.time + 120000;
		if (mode === "invalid delay")
			await f.db.use((db) =>
				db.run(
					sql`UPDATE gallery_pair_member SET details=json_set(details,'$.retirement.retryDue',${due - 1}) WHERE position=2`,
				),
			);
		const deadline = () =>
			f.db.use((db) => db.get(sql`SELECT expires_at FROM image_job WHERE id=${id}`));
		if (mode === "live") {
			expect(await reopenedPairs(f.db)).toEqual([
				{
					job_id: id,
					position: 2,
					generation: 1,
					cause: "completion",
					revision: retirement.revision,
				},
			]);
			controls.expiry = due + 1000;
			await h.refresh();
			expect(await deadline()).toEqual({ expires_at: controls.expiry });
			expect(await saves.expirePairStaged(id, controls.time)).toBe(0);
		}
		controls.expiry = due;
		await h.refresh();
		expect(await deadline()).toEqual({ expires_at: mode === "live" ? due : previous });
		expect(controls.wakes).toHaveLength(mode === "live" ? 3 : 1);
		expect(await saves.expirePairStaged(id, controls.time)).toBe(1);
		expect(await saves.expirePairStaged(id, controls.time)).toBe(0);
		expect(await reopenedPairs(f.db)).toBeEmpty();
		expect((await charges(f))[1]).toMatchObject({
			tries: 2,
			bytes: capture.bytes,
			retiring: retirement.revision,
		});
		const row = await f.db.use((db) =>
			db.get<{ details: string }>(sql`SELECT details FROM gallery_pair_member WHERE position=2`),
		);
		const { classifiedAt: _at, retryDue: _due, ...identity } = retirement;
		expect(JSON.parse(row?.details ?? "{}").retirement).toEqual(identity);
		await h.jobs.close();
	},
);

test.each(["lost prior", "recorded loss", "changed prior", "both lost", "after unlink"])(
	"a timed retirement rechecks the survivor at restart and through directory sync (%s)",
	async (kind) => {
		await using f = await openDelivery();
		const { h, path, prior, retirement } = await retiredFrame(f, true);
		const remove = fs.rm;
		if (kind === "changed prior") await writeFile(prior.path, "bad");
		else if (kind !== "after unlink") await remove(prior.path);
		if (kind === "both lost") await remove(path);
		if (kind === "recorded loss") {
			await f.db.use(async (db) => {
				await db.run(sql`UPDATE gallery_original SET available=0 WHERE position=2`);
				await db.run(
					sql`UPDATE gallery_pair_member SET outcome='unavailable',hold=NULL WHERE position=2`,
				);
			});
		}
		await h.reopen();
		using _remove = spyOn(fs, "rm").mockImplementation(async (p, options) => {
			await remove(p, options);
			if (kind === "after unlink" && path === p) await remove(prior.path, { force: true });
		});
		const { worker } = startRetirement(f, h);
		await worker.idle();
		if (kind === "after unlink") {
			h.controls.time += 30000;
			worker.recheck();
			await worker.idle();
		}
		const retained = kind === "lost prior" || kind === "recorded loss" || kind === "changed prior";
		expect((await charges(f))[1]).toMatchObject({
			bytes: null,
			retiring: null,
			tries: 2,
			outcome: retained ? "damaged" : "unavailable",
		});
		if (retained) {
			expect(await readFile(path, "utf8")).toBe("rejected");
			expect((await originalStorage(f.db).list(h.id)).find((r) => r.position === 2)).toMatchObject({
				revision: retirement.revision,
				classification: "damaged",
				available: 1,
			});
		}
		expect(
			await f.db.use((db) =>
				db.get(sql`SELECT due,hold FROM gallery_pair_member WHERE position=2`),
			),
		).toEqual({ due: null, hold: retained ? "failed" : null });
		await h.jobs.close();
	},
);

test.each(["withdrawal", "shutdown"])(
	"retirement loses authority after unlink (%s)",
	async (kind) => {
		await using f = await openDelivery();
		const { h, path, retirement } = await retiredFrame(f, true);
		const storage = originalStorage(f.db);
		const [row] = await storage.pendingPairRetirements(() => true);
		const stop = new AbortController();
		const remove = fs.rm;
		let readable = true;
		const checks: boolean[] = [];
		using _remove = spyOn(fs, "rm").mockImplementation(async (p, options) => {
			await remove(p, options);
			if (p !== path) return;
			readable = false;
			if (kind === "shutdown") stop.abort();
		});
		const release = storage.retirePair(
			row,
			() => true,
			{
				now: () => h.controls.time,
				readable: async () => {
					checks.push(readable);
					return readable;
				},
				available: async () => true,
				bind: () => {
					throw Error("Unexpected retry");
				},
			},
			stop.signal,
		);
		if (kind === "shutdown") await expect(release).rejects.toThrow();
		else await release;
		expect(readable).toBe(false);
		const aborted = kind === "shutdown";
		expect(checks).toEqual(aborted ? [true] : [true, false]);
		expect((await charges(f))[1]).toMatchObject({
			retiring: aborted ? retirement.revision : null,
			bytes: aborted ? capture.bytes : null,
			tries: 2,
		});
		expect(
			await f.db.use((db) =>
				db.get(sql`SELECT due,hold FROM gallery_pair_member WHERE position=2`),
			),
		).toEqual({ due: null, hold: "failed" });
		await h.jobs.close();
	},
);

test("joint removal during survivor inspection retires the candidate and suppresses recovery", async () => {
	await using f = await openDelivery();
	const { h, prior, path } = await retiredFrame(f, true);
	await h.reopen();
	const paused = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const stat = fs.lstat;
	let block = true;
	using _block = spyOn(fs, "lstat").mockImplementation((async (name, options) => {
		const result = await stat(name, options);
		if (block && name === prior.path) {
			block = false;
			paused.resolve();
			await resume.promise;
		}
		return result;
	}) as typeof fs.lstat);
	const { worker, requested } = startRetirement(f, h);
	const gallery = offlineGallery(f, h, worker.discard);
	try {
		await paused.promise;
		expect(
			await gallery.removePair?.(
				h.id,
				2,
				prior.revision,
				"remove-both",
				new AbortController().signal,
			),
		).toBe("complete");
	} finally {
		resume.resolve();
	}
	await worker.idle();
	expect(await Bun.file(path).exists()).toBeFalse();
	expect(await Bun.file(prior.path).exists()).toBeFalse();
	expect(await charges(f)).toMatchObject([
		{ bytes: null },
		{ bytes: null, tries: 2, retiring: null },
	]);
	expect(requested).toBeEmpty();
	expect(h.controls.reads).toBe(1);
	expect(await h.jobs.pairWorker?.pendingRead(h.id)).toBeFalse();
	await h.jobs.close();
});

test.each(["missing", "restored"])(
	"an attachment leaves the held frame unchanged when its file is %s",
	async (kind) => {
		await using f = await openDelivery();
		const { h, prior } = await retiredFrame(f);
		try {
			const gallery = offlineGallery(f, h);
			const ref = { position: 2, revision: prior.revision } as const;
			const before = await originalStorage(f.db).list(h.id);
			const bytes = await readFile(prior.path);
			await fs.rename(prior.path, `${prior.path}.old`);
			if (kind === "restored") await writeFile(prior.path, bytes);
			const response = await gallery.downloadCapture(h.id, ref, new AbortController().signal);
			if (!response) throw Error("Missing attachment");
			await expect(response.arrayBuffer()).rejects.toThrow("Saved file unavailable.");
			expect(await originalStorage(f.db).list(h.id)).toEqual(before);
		} finally {
			await h.jobs.close();
		}
	},
);

test.each(["live", "restart"])(
	"a missing survivor defers terminal cleanup without blocking the clip (%s)",
	async (mode) => {
		await using f = await openDelivery();
		const { h, prior, path } = await retiredFrame(f);
		const { controls } = h;
		try {
			const before = (await charges(f))[1];
			const reads = controls.reads;
			const bytes = await readFile(prior.path);
			await fs.rm(prior.path);
			if (mode === "restart") await h.reopen();
			const { worker, requested } = startRetirement(f, h, () => new Response(clip));
			await worker.idle();
			const [video, frame] = await charges(f);
			expect(video).toMatchObject({ outcome: "saved", bytes: null });
			expect(frame).toEqual(before);
			expect(await readFile(path, "utf8")).toBe("rejected");

			// A second refusal starts another full delay even if the owner restores the file.
			controls.time += 30_000;
			worker.recheck();
			await worker.idle();
			await writeFile(prior.path, bytes);
			controls.time += 29_999;
			worker.recheck();
			await worker.idle();
			expect((await charges(f))[1]).toEqual(before);
			expect(await readFile(path, "utf8")).toBe("rejected");

			controls.time++;
			worker.recheck();
			await worker.idle();
			expect(await Bun.file(path).exists()).toBe(false);
			expect(await readFile(prior.path)).toEqual(bytes);
			expect((await charges(f))[1]).toMatchObject({
				outcome: "damaged",
				tries: 2,
				retiring: null,
				attempt: null,
				bytes: null,
				due: null,
			});
			expect(requested).toEqual(["/clip"]);
			expect(controls.reads).toBe(reads + Number(mode === "restart"));
		} finally {
			await h.jobs.close();
		}
	},
);

test.each([true, false])("retirement rejects crossed cleanup paths (timed %s)", async (timed) => {
	await using f = await openDelivery();
	const { h, path } = await retiredFrame(f, timed);
	try {
		const records = pairRetirements(f.db, () => true);
		const [row] = await records.pending();
		const guard = { survivor: row.survivor.file_identity, unchanged: async () => true };
		const retry = {
			now: () => h.controls.time,
			readable: async () => false,
			available: async () => false,
			bind() {
				throw Error("Unexpected retry");
			},
		};
		let removed = false;
		await expect(
			records.finish(
				row,
				async () => {
					removed = true;
				},
				guard,
				timed ? undefined : retry,
			),
		).rejects.toThrow("Stale pair retirement");
		expect(removed).toBeFalse();
		expect(await readFile(path, "utf8")).toBe("rejected");
	} finally {
		await h.jobs.close();
	}
});

test("after unlink, a lost survivor cannot strand the retirement charge", async () => {
	await using f = await openDelivery();
	const { h, prior, path } = await retiredFrame(f);
	try {
		const store = originalStorage(f.db);
		const remove = fs.rm;
		using _lost = spyOn(fs, "rm").mockImplementation(async (name, options) => {
			await remove(name, options);
			if (name === path) await remove(prior.path);
		});
		await store.recover(() => true);
		expect(await Bun.file(path).exists()).toBeFalse();
		expect((await charges(f))[1].bytes).toBe(capture.bytes);
		await h.reopen();
		expect((await charges(f))[1]).toMatchObject({
			outcome: "unavailable",
			bytes: null,
			retiring: null,
		});
	} finally {
		await h.jobs.close();
	}
});
