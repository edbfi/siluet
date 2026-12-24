import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { sql } from "drizzle-orm";
import {
	completedRemoval,
	pendingReceipt,
	removalReservations,
} from "../../db/pair-removal-receipt";
import { providerStore } from "../../db/provider-store";
import { bytes } from "../../db/seedance-pair-staging.fixture";
import { seedancePairHandoffs } from "../jobs/pair-handoff";
import { models } from "../queue/seedance-pair.fixture";
import { seedanceDelivery } from "./gallery";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { pairReader } from "./pair-delivery";
import { pairPosterName } from "./pair-poster-name";
import { frame } from "./pair-verification.fixture";
import { pendingReplacement, setup } from "./seedance-pair-verification.fixture";

const signal = new AbortController().signal;

test.each(models)(
	"%s refuses a charged sibling and a published capture still returning to the tracker",
	async (model) => {
		await using f = await openDelivery();
		const { h, save } = await setup(f, model);
		const id = h.row.id;
		await save(1);
		const [video] = await originalStorage(f.db).list(id);
		const remove = () => h.tracker.removePair(id, 1, video.revision, "remove-both", signal);
		using reader = pairReader(f.db, id, signal);
		expect(await remove()).toBe("refused");
		const use = f.db.use;
		let during: string | undefined;
		{
			using _published = spyOn(f.db, "use").mockImplementation(async (work) => {
				const result = await use(work);
				if (
					during === undefined &&
					(await use((db) =>
						db.get(sql`SELECT 1 FROM gallery_original WHERE job_id=${id} AND position=2`),
					))
				) {
					during = "checking";
					during = await remove();
				}
				return result;
			});
			await save(2);
		}
		expect(during).toBe("refused");
		expect(reader.signal.aborted).toBeFalse();
		expect(await remove()).toBe("complete");
		expect(reader.signal.aborted).toBeTrue();
		expect(h.timers.size).toBe(0);
	},
);

test.each(models)(
	"%s only Jobs can finish a Gallery removal with the original selection",
	async (model) => {
		await using f = await openDelivery();
		const { h, prior, slot, writer, charged } = await pendingReplacement(f, undefined, model);
		const id = h.row.id;
		await providerStore(f.db).remove("toapis");
		const originals = await originalStorage(f.db).list(id);
		const sibling = originals.find((o) => o.position !== slot.position);
		const video = originals.find((o) => o.position === 1);
		if (!sibling || !video) throw Error("Missing sibling or video");
		const { removeGalleryPair, removePair } = h.tracker;
		expect(await removeGalleryPair(id, slot.position, prior.revision, "remove-both", signal)).toBe(
			"refused",
		);
		const poster = join(f.db.directory, pairPosterName(video.revision));
		const partial = `${poster}.part`;
		await fs.writeFile(poster, "poster");
		const unrelated = join(f.db.directory, "unrelated");
		await fs.writeFile(unrelated, "keep");
		await fs.symlink(unrelated, partial);
		const retry = () => removePair(id, sibling.position, sibling.revision, "retry", signal);
		expect(
			await removeGalleryPair(id, sibling.position, sibling.revision, "remove-both", signal),
		).toBe("pending");
		expect(h.timers.size).toBe(0);
		const receipt = await f.db.use((db) => pendingReceipt(db, id, "seedance-service"));
		expect(receipt?.intent.files).toHaveLength(3);
		expect(await charged()).toEqual({ bytes, attempt: writer.token });
		expect((await fs.lstat(partial)).isSymbolicLink()).toBeTrue();
		await fs.unlink(partial);
		await fs.writeFile(partial, "abandoned");
		expect(await removeGalleryPair(id, sibling.position, sibling.revision, "retry", signal)).toBe(
			"refused",
		);
		expect(await removePair(id, slot.position, sibling.revision, "retry", signal)).toBe("refused");
		expect(await removePair(id, sibling.position, prior.revision, "retry", signal)).toBe("refused");
		expect(await retry()).toBe("complete");
		expect(await charged()).toBeUndefined();
		expect(await f.db.use((db) => completedRemoval(db, id, "seedance-service"))).toBeTruthy();
		expect(await f.db.use(removalReservations)).toBeUndefined();
		expect(await fs.readFile(unrelated, "utf8")).toBe("keep");
		expect(
			(await fs.readdir(f.db.directory)).filter((name) => /^(original-|pair-poster-)/.test(name)),
		).toBeEmpty();
	},
);

test("reopening cannot finish a pending removal even with the exact selection", async () => {
	await using f = await openDelivery();
	const { h, prior, slot } = await pendingReplacement(f);
	const id = h.row.id;
	const stop = new AbortController();
	using reader = pairReader(f.db, id, signal);
	reader.signal.addEventListener("abort", () => stop.abort());
	expect(
		await h.tracker.removePair(id, slot.position, prior.revision, "remove-both", stop.signal),
	).toBe("refused");
	expect(await f.db.use((db) => pendingReceipt(db, id, "seedance-service"))).toBeUndefined();
	expect(h.timers.size).toBe(1);
	{
		using _busy = spyOn(fs, "rm").mockRejectedValueOnce(Error("busy"));
		expect(
			await h.tracker.removePair(id, slot.position, prior.revision, "remove-both", signal),
		).toBe("pending");
	}
	await f.reopenInstallation();
	expect(await h.tracker.removePair(id, slot.position, prior.revision, "retry", signal)).toBe(
		"refused",
	);
	const reopened = seedancePairHandoffs(
		f.db,
		() => true,
		h.clock,
		() => () => {},
		() => {},
	);
	expect(await reopened.removePair(id, slot.position, prior.revision, "retry", signal)).toBe(
		"refused",
	);
	expect(await f.db.use((db) => pendingReceipt(db, id, "seedance-service"))).toBeDefined();
	expect(await Bun.file(prior.path).exists()).toBeTrue();
});

test("a published export survives removal while waiting for directory sync", async () => {
	await using f = await openDelivery();
	const { h, save } = await setup(f);
	const id = h.row.id;
	await save(1);
	await save(2);
	const gallery = seedanceDelivery(f.db, {
		enabled: () => true,
		reading: () => false,
		now: h.clock,
	});
	const [video, image] = await originalStorage(f.db).list(id);
	const first = await gallery.exportOriginal(id, signal, video);
	if (!first) throw Error("Missing first export");
	const folder = dirname(first.path);
	const open = fs.open;
	let removed: string | undefined;
	using _sync = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		if (path === folder && !removed)
			removed = await h.tracker.removePair(id, 2, image.revision, "remove-both", signal);
		return open(path, ...args);
	});
	const second = await gallery.exportOriginal(id, signal, image);
	expect(removed).toBe("complete");
	if (!second) throw Error("Missing second export");
	expect(await fs.readFile(second.path)).toEqual(frame);
	expect(await Bun.file(first.path).exists()).toBeTrue();
	expect(await fs.readdir(folder)).toHaveLength(2);
});

test("concurrent and cancelled cleanups wait for the owner to retry and sync", async () => {
	await using f = await openDelivery();
	const { h, prior, slot, charged } = await pendingReplacement(f);
	const id = h.row.id;
	const stop = new AbortController();
	const retry = () => h.tracker.removePair(id, slot.position, prior.revision, "retry", signal);
	const rm = fs.rm;
	let concurrent: string | undefined;
	{
		using _rm = spyOn(fs, "rm").mockImplementationOnce(async (path, options) => {
			await rm(path, options);
			concurrent = await retry();
			stop.abort();
		});
		expect(
			await h.tracker.removePair(id, slot.position, prior.revision, "remove-both", stop.signal),
		).toBe("pending");
	}
	expect(concurrent).toBe("refused");
	expect(await charged()).toBeDefined();
	const open = fs.open;
	let attempts = 0;
	using _open = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		if (path === f.db.directory && ++attempts === 1) throw Error("cannot sync");
		return open(path, ...args);
	});
	expect(await retry()).toBe("pending");
	expect(await charged()).toBeDefined();
	expect(await retry()).toBe("complete");
	expect(attempts).toBe(2);
	expect(await charged()).toBeUndefined();
});

test("withdrawing the fixture refuses removal and stops an active cleanup after one unlink", async () => {
	await using f = await openDelivery();
	const { h, prior, slot, charged } = await pendingReplacement(f);
	const remove = (mode: "remove-both" | "retry") =>
		h.tracker.removePair(h.row.id, slot.position, prior.revision, mode, signal);
	h.controls.enabled = false;
	expect(await remove("remove-both")).toBe("refused");
	expect(h.timers.size).toBe(1);
	h.controls.enabled = true;
	const rm = fs.rm;
	{
		using unlink = spyOn(fs, "rm").mockImplementationOnce(async (path, options) => {
			await rm(path, options);
			h.controls.enabled = false;
		});
		expect(await remove("remove-both")).toBe("pending");
		expect(unlink).toHaveBeenCalledTimes(1);
	}
	expect(await charged()).toBeDefined();
	h.controls.enabled = true;
	expect(await remove("retry")).toBe("complete");
	expect(await charged()).toBeUndefined();
});

test("a path lookup loop cannot confirm a missing Seedance file", async () => {
	await using f = await openDelivery();
	const { h, prior, slot, charged } = await pendingReplacement(f);
	const remove = (mode: "remove-both" | "retry") =>
		h.tracker.removePair(h.row.id, slot.position, prior.revision, mode, signal);
	{
		using _loop = spyOn(fs, "lstat").mockRejectedValueOnce(
			Object.assign(Error("loop"), { code: "ELOOP" }),
		);
		expect(await remove("remove-both")).toBe("pending");
	}
	expect(await charged()).toBeDefined();
	expect(await Bun.file(prior.path).exists()).toBeTrue();
	expect(await remove("retry")).toBe("complete");
	expect(await Bun.file(prior.path).exists()).toBeFalse();
});

test("a second tracker prevents either from removing files", async () => {
	await using f = await openDelivery();
	const { h, prior, slot } = await pendingReplacement(f);
	const other = seedancePairHandoffs(
		f.db,
		() => true,
		h.clock,
		() => () => {},
		() => {},
	);
	for (const tracker of [h.tracker, other]) {
		expect(
			await tracker.removePair(h.row.id, slot.position, prior.revision, "remove-both", signal),
		).toBe("refused");
	}
	expect(await Bun.file(prior.path).exists()).toBeTrue();
	expect(h.timers.size).toBe(1);
});

test("clearing the tracker after commit leaves cleanup pending without retry authority", async () => {
	await using f = await openDelivery();
	const { h, prior, slot } = await pendingReplacement(f);
	const id = h.row.id;
	const use = f.db.use;
	using _clear = spyOn(f.db, "use").mockImplementation(async (work) => {
		const result = await use(work);
		if (result === "committed") h.tracker.clear();
		return result;
	});
	const remove = (mode: "remove-both" | "retry") =>
		h.tracker.removePair(id, slot.position, prior.revision, mode, signal);
	expect(await remove("remove-both")).toBe("pending");
	expect(await use((db) => pendingReceipt(db, id, "seedance-service"))).toBeDefined();
	expect(await remove("retry")).toBe("refused");
	expect(await Bun.file(prior.path).exists()).toBeTrue();
});
