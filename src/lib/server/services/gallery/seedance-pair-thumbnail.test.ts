import { expect, spyOn, test } from "bun:test";
import { unlink } from "node:fs/promises";
import sharp from "sharp";
import { providerStore } from "../../db/provider-store";
import { models } from "../queue/seedance-pair.fixture";
import { seedanceDelivery } from "./gallery";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { access, setup } from "./seedance-pair-verification.fixture";

const signal = new AbortController().signal;

test.each(models)(
	"%s serves a verified frame tile as WebP after disconnect and restart",
	async (model) => {
		await using f = await openDelivery();
		const { h, save, finish, slots } = await setup(f, model);
		const { id } = h.row;
		await save(2);
		const [row] = await originalStorage(f.db).list(id);
		expect(seedanceDelivery(f.db, access(h)).pairThumbnail).toBeUndefined();
		const gallery = () => seedanceDelivery(f.db, { ...access(h), verification: slots });
		expect(await gallery().pairThumbnail?.(id, row.revision, false, signal)).toBeNull();
		await finish(2);
		h.tracker.clear();
		await providerStore(f.db).remove("toapis");
		await f.reopenInstallation();
		const offline = gallery();
		const [tile] = (await offline.pairTiles(signal)) ?? [];
		const revision = tile?.frameRevision;
		if (!revision || !offline.pairThumbnail) throw Error("No saved frame thumbnail");
		expect(revision).toBe(row.revision);
		const thumbnail = await offline.pairThumbnail(id, revision, false, signal);
		if (!thumbnail?.bytes) throw Error("Missing thumbnail");
		expect(thumbnail.revision).toBe(revision);
		expect(thumbnail.bytes.length).toBeLessThanOrEqual(256 * 1024);
		expect(await sharp(thumbnail.bytes).metadata()).toMatchObject({
			format: "webp",
			width: 10,
			height: 8,
		});
	},
);

test("a Seedance thumbnail shares read and decode permits and withholds a stale render", async () => {
	await using f = await openDelivery();
	const { h, save, finish, slots } = await setup(f);
	const { id } = h.row;
	await save(2);
	await finish(2);
	const [row] = await originalStorage(f.db).list(id);
	const { revision } = row;
	const lost: string[] = [];
	const gallery = seedanceDelivery(f.db, { ...access(h), verification: slots }, (file) =>
		lost.push(file.revision),
	);
	const { pairThumbnail } = gallery;
	if (!pairThumbnail) throw Error("No thumbnail reader");
	const read = (head = false, retained?: string) =>
		pairThumbnail(id, revision, head, signal, retained);
	const started = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<Buffer>();
	using render = spyOn(Object.getPrototypeOf(sharp()), "toBuffer").mockImplementationOnce(() => {
		started.resolve();
		return resume.promise;
	});
	const active = read();
	await Promise.race([started.promise, active]);
	expect(render).toHaveBeenCalledTimes(1);
	const held = await gallery.openPairMedia(id, 2, revision, false, signal);
	if (held?.kind !== "image") throw Error("No free image read");
	const stop = new AbortController();
	let sent = false;
	const pending = gallery.downloadCapture(id, row, stop.signal).then((result) => {
		sent = true;
		return result;
	});
	try {
		// Metadata requests need neither of the two occupied read slots.
		await Promise.resolve();
		expect(await read(true)).toEqual({ revision });
		expect(await read(false, revision)).toEqual({ revision });
		expect(sent).toBeFalse();
		expect(slots.held()).toBe(1);
		await unlink(row.path);
		expect(await read(true)).toBeNull();
		expect(await read(false, revision)).toBeNull();
		expect(lost).toEqual([]);
	} finally {
		stop.abort();
		held.image.release();
		resume.resolve(Buffer.from("stale"));
		await Promise.allSettled([pending, active]);
	}
	await expect(pending).rejects.toBe(stop.signal.reason);
	expect(await active).toBeNull();
	expect(slots.held()).toBe(0);
	expect(lost).toEqual([revision]);
	expect(await read()).toBeNull();
	expect(lost).toEqual([revision]);
});
