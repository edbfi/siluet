import { expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { deliveryRevision } from "../../db/delivery-revision";
import { originalName } from "../../db/gallery-original";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { runtimeEntry } from "../../db/runtime-installation";
import { freeSpaceFloor, ScratchFull } from "../media-staging/disk-space";
import { fileIdentity } from "./file-integrity";
import { createGallery } from "./gallery";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, clip, frame, offlineGallery } from "./pair-verification.fixture";

const signal = new AbortController().signal;

async function setup(f: DeliveryFixture) {
	const { h, slots, save, finish } = await captured(f);
	await save(1);
	const [video] = await originalStorage(f.db).list(h.id);
	const { revision } = video;
	const path = join(f.db.directory, `pair-poster-${revision}`);
	const gallery = () =>
		createGallery(f.db, {
			offlinePair: h.jobs.pairWorker && { ...h.jobs.pairWorker, now: () => h.controls.time },
			verification: slots,
		});
	const read = () => gallery().pairPoster?.(h.id, revision, signal);
	const post = (request = signal, bytes = frame) =>
		gallery().savePairPoster?.(h.id, revision, "image/jpeg", bytes, request);
	return { h, slots, save, finish, video, path, gallery, read, post, entry: runtimeEntry(f.db) };
}

test("only the current verified video accepts a frame, including after offline restart", async () => {
	await using f = await openDelivery();
	const { h, save, finish, video, path, read, post } = await setup(f);
	const ordinary = createGallery(f.db);
	expect(ordinary.pairPoster).toBeUndefined();
	expect(ordinary.savePairPoster).toBeUndefined();
	expect(await post()).toBe("unavailable");
	await finish(1);
	h.controls.enabled = false;
	expect(await post()).toBe("unavailable");
	h.controls.enabled = true;
	expect(await post(signal, Buffer.alloc(0))).toBeNull();
	await save(2);
	await finish(2);
	await providerStore(f.db).remove("toapis");
	h.controls.time = h.controls.expiry + 1;
	await h.reopen();
	const staging = () => f.db.use((db) => db.all(sql`SELECT * FROM gallery_staging`));
	const initial = await staging();
	{
		using opens = spyOn(fs, "open");
		expect(await Promise.all([post(), post()])).toEqual(expect.arrayContaining([true, false]));
		expect(await post(signal, Buffer.alloc(0))).toBe(false);
		const poster = await read();
		if (!poster) throw Error("missing poster");
		expect(await sharp(poster).metadata()).toMatchObject({ format: "webp" });
		expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
		expect((await fs.stat(path)).size).toBe(poster.length + 32);
		expect(opens.mock.calls.some(([name]) => name === video.path)).toBeFalse();
	}
	expect(await staging()).toEqual(initial);
	expect(h.controls.reads).toBe(1);
	await h.jobs.close();
});

test("capture respects the disk floor and keeps damaged records, links and occupied scratch intact", async () => {
	await using f = await openDelivery();
	const { h, finish, path, read, post, entry } = await setup(f);
	await finish(1);
	{
		const full = Object.assign(Error("disk full"), { code: "ENOSPC" });
		using _busy = spyOn(Object.getPrototypeOf(sharp()), "toBuffer").mockRejectedValueOnce(full);
		await expect(post()).rejects.toBe(full);
	}
	await fs.writeFile(`${path}.part`, "reserved");
	await expect(post()).rejects.toMatchObject({ code: "EEXIST" });
	expect(await fs.readFile(`${path}.part`, "utf8")).toBe("reserved");
	await fs.rm(`${path}.part`);
	expect(await post()).toBe(true);
	const record = await fs.readFile(path);
	record[0] ^= 1;
	await fs.writeFile(path, record);
	expect(await read()).toBeNull();
	expect(await post()).toBe(false);
	expect(await fs.readFile(path)).toEqual(record);
	await fs.rm(path);
	await fs.symlink("missing", path);
	expect(await post()).toBe(false);
	expect(await fs.readlink(path)).toBe("missing");
	await fs.rm(path);
	const space = disk.statfsSync(f.db.directory, { bigint: true });
	{
		using _short = spyOn(disk, "statfsSync").mockReturnValue({
			...space,
			bsize: 1n,
			bavail: freeSpaceFloor + BigInt(record.length) - 1n,
		});
		await expect(post()).rejects.toBeInstanceOf(ScratchFull);
	}
	expect(await post()).toBe(true);
	expect(entry.pendingDisk).toBe(0n);
	await h.jobs.close();
});

test("poster operations neither repair a restored video nor open the original", async () => {
	await using f = await openDelivery();
	const { h, finish, video, read, post } = await setup(f);
	await finish(1);
	expect(await post()).toBe(true);
	await fs.rm(video.path);
	await fs.writeFile(video.path, clip);
	{
		using opens = spyOn(fs, "open");
		expect(await read()).toBeNull();
		expect(await post()).toBe("unavailable");
		expect(opens.mock.calls.some(([path]) => path === video.path)).toBeFalse();
	}
	expect((await originalStorage(f.db).list(h.id))[0].file_identity).toBe(video.file_identity);
	await h.reopen();
	expect(await read()).toBeTruthy();
	await h.jobs.close();
});

test.each(["abort", "shutdown", "access", "file", "occupied", "scratch"])(
	"the final poster check rejects a change to %s before publication",
	async (change) => {
		await using f = await openDelivery();
		const { h, finish, video, path, post, entry } = await setup(f);
		await finish(1);
		const stop = new AbortController();
		const interrupted = Error("interrupted");
		const open = fs.open;
		using _pause = spyOn(fs, "open").mockImplementation(async (name, ...args) => {
			const file = await open(name, ...args);
			if (name === `${path}.part`) {
				const close = file.close.bind(file);
				spyOn(file, "close").mockImplementationOnce(async () => {
					await close();
					expect(entry.pendingDisk).toBe(BigInt((await fs.stat(name)).size));
					if (change === "abort") stop.abort(interrupted);
					if (change === "shutdown") entry.closing.abort(interrupted);
					if (change === "access") h.controls.enabled = false;
					if (change === "file") await fs.rm(video.path);
					if (change === "occupied") await fs.writeFile(path, "first");
					if (change === "scratch") {
						await fs.rm(name);
						await fs.symlink(video.path, name);
					}
				});
			}
			return file;
		});
		const result = post(stop.signal);
		if (change === "abort" || change === "shutdown") await expect(result).rejects.toBe(interrupted);
		else if (change === "scratch") await expect(result).rejects.toThrow("poster scratch");
		else expect(await result).toBe(change === "occupied" ? false : "unavailable");
		if (change === "occupied") expect(await fs.readFile(path, "utf8")).toBe("first");
		else expect(await Bun.file(path).exists()).toBeFalse();
		if (change === "scratch") expect(await fs.readlink(`${path}.part`)).toBe(video.path);
		else expect(await Bun.file(`${path}.part`).exists()).toBeFalse();
		expect(entry.pendingDisk).toBe(0n);
		expect(entry.pairReaders.size).toBe(0);
		await h.jobs.close();
	},
);

test("joint removal cancels a registered poster waiting for the shared decoder", async () => {
	await using f = await openDelivery();
	const { h, slots, finish, video, post, entry } = await setup(f);
	await finish(1);
	const release = await slots.take(signal);
	const waiting = Promise.withResolvers<void>();
	const run = slots.run;
	using _blocked = spyOn(slots, "run").mockImplementation((...args) => {
		waiting.resolve();
		return run(...args);
	});
	const pending = post();
	try {
		await waiting.promise;
		expect(entry.pairReaders.get(h.id)?.size).toBe(1);
		const removing = offlineGallery(f, h, async (id) => h.jobs.pairWorker?.discard(id));
		await removing.removePair?.(h.id, 1, video.revision, "remove-both", signal);
		expect(await pending).toBe("unavailable");
		expect(entry.pairReaders.size).toBe(0);
	} finally {
		release();
	}
	await h.jobs.close();
});

test("reading a poster rechecks ownership at handoff and a collision also blocks capture", async () => {
	await using f = await openDelivery();
	const { h, finish, path, read, post } = await setup(f);
	await finish(1);
	expect(await post()).toBe(true);
	const open = fs.open;
	using _pause = spyOn(fs, "open").mockImplementation(async (name, ...args) => {
		const file = await open(name, ...args);
		if (name === path) {
			await f.db.use((db) =>
				db.run(
					sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at) VALUES(${h.id},'deleting','image/jpeg',1,1,1,'x',1)`,
				),
			);
		}
		return file;
	});
	expect(await read()).toBeNull();
	expect(await post()).toBe("unavailable");
	await h.jobs.close();
});

test("capture releases the installation while encoding and refuses a changed publication", async () => {
	await using f = await openDelivery();
	const { h, finish, path, post, slots } = await setup(f);
	await finish(1);
	using _pause = spyOn(Object.getPrototypeOf(sharp()), "toBuffer").mockImplementationOnce(
		async () => {
			await f.db.use((db) =>
				db.run(sql`UPDATE gallery_pair_member SET saved_at=saved_at+1 WHERE position=1`),
			);
			return Buffer.from("stale");
		},
	);
	expect(await post()).toBe("unavailable");
	expect(await Bun.file(path).exists()).toBeFalse();
	expect(slots.held()).toBe(0);
	await h.jobs.close();
});

test("an equal-byte replacement cannot use the old revision or its copied poster record", async () => {
	await using f = await openDelivery();
	const { h, finish, video, path, read, post, gallery } = await setup(f);
	await finish(1);
	expect(await post()).toBe(true);
	const job = await imageJobStore(f.db).get(h.id);
	if (!job) throw Error("missing job");
	const attempt = crypto.randomUUID();
	const revision = deliveryRevision(job, attempt, 1, video.digest);
	const replacement = join(f.db.directory, originalName(revision));
	await fs.writeFile(replacement, clip);
	const identity = fileIdentity(await fs.lstat(replacement, { bigint: true }));
	await f.db.use(async (db) => {
		await db.run(
			sql`UPDATE gallery_original SET writing_attempt=${attempt},revision=${revision},file_identity=${identity} WHERE position=1`,
		);
		await db.run(sql`UPDATE gallery_pair_member SET revision=${revision} WHERE position=1`);
	});
	await fs.copyFile(path, join(f.db.directory, `pair-poster-${revision}`));
	expect(await read()).toBeNull();
	expect(await post()).toBe("unavailable");
	expect(await gallery().pairPoster?.(h.id, revision, signal)).toBeNull();
	expect(await gallery().savePairPoster?.(h.id, revision, "image/jpeg", frame, signal)).toBe(false);
	await h.jobs.close();
});

test("poster presence cannot transfer to a changed video publication during stat", async () => {
	await using f = await openDelivery();
	const { h, finish, path, gallery, post } = await setup(f);
	await finish(1);
	expect(await post()).toBe(true);
	const detail = () => gallery().pairDetail?.(h.id, signal, true);
	const initial = (await detail())?.gallery?.members[0];
	if (!initial || !("savedAt" in initial)) throw Error("missing publication");
	expect(initial).toMatchObject({ poster: true });
	const stat = fs.lstat;
	using _probe = spyOn(fs, "lstat").mockImplementation((async (name, options) => {
		if (name === path)
			await f.db.use((db) =>
				db.run(
					sql`UPDATE gallery_pair_member SET saved_at=saved_at-1 WHERE job_id=${h.id} AND position=1`,
				),
			);
		return stat(name, options);
	}) as typeof fs.lstat);
	const next = (await detail())?.gallery?.members[0];
	expect(next).toMatchObject({ savedAt: initial.savedAt - 1 });
	expect(next).not.toHaveProperty("poster");
	await h.jobs.close();
});
