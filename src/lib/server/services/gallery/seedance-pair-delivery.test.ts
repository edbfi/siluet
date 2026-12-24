import { expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import { lstat, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { providerStore } from "../../db/provider-store";
import { runtimeEntry } from "../../db/runtime-installation";
import { freeSpaceFloor, ScratchFull } from "../media-staging/disk-space";
import { models } from "../queue/seedance-pair.fixture";
import { videoByteLimit } from "../video-media/limits";
import type { CaptureRef } from "./captured-original";
import { fileIdentity } from "./file-integrity";
import { createGallery, seedanceOriginalDelivery } from "./gallery";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { frame } from "./pair-verification.fixture";
import { clip, damaged, pendingReplacement, setup } from "./seedance-pair-verification.fixture";
import { productionSave } from "./seedream-save.fixture";

const signal = new AbortController().signal;
const access = (h: Awaited<ReturnType<typeof setup>>["h"]) => ({
	enabled: () => h.controls.enabled,
	reading: () => false,
	now: h.clock,
});

test.each(models)(
	"%s delivers only an explicit primary as a private attachment or exact export without a key",
	async (model) => {
		await using f = await openDelivery();
		const { h, save, calls } = await setup(f, model);
		const id = h.row.id;
		await save(1);
		await save(2);
		const rows = await originalStorage(f.db).list(id);
		expect(rows).toHaveLength(2);
		await providerStore(f.db).remove("toapis");
		h.tracker.clear();
		await f.reopenInstallation();
		const gallery = seedanceOriginalDelivery(f.db, access(h));
		const happy = createGallery(f.db, { offlinePair: access(h) });
		for (const { position, revision } of rows) {
			const ref = { position, revision };
			expect(await happy.downloadCapture(id, ref, signal)).toBeNull();
			expect(await happy.exportOriginal(id, signal, ref)).toBeNull();
			for (const bad of [undefined, position, { position: 3 - position, revision }]) {
				expect(await gallery.downloadCapture(id, bad as CaptureRef, signal)).toBeNull();
				expect(await gallery.exportOriginal(id, signal, bad as CaptureRef)).toBeNull();
			}
			const bytes = Buffer.from(position === 1 ? clip : frame);
			const response = await gallery.downloadCapture(id, ref, signal);
			if (!response) throw Error("No attachment");
			expect(response.headers.get("content-disposition")).toEndWith(`-${position}.bin"`);
			expect(response.headers.get("content-type")).toBe("application/octet-stream");
			expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
			const result = await gallery.exportOriginal(id, signal, ref);
			if (!result) throw Error("No export");
			expect(await readFile(result.path)).toEqual(bytes);
		}
		expect(calls).toEqual(["/clip", "/frame"]);
		expect(h.controls.posts).toBe(1);
		expect(h.controls.reads).toHaveLength(1);
	},
);

test("Seedance stops before the next intermediate chunk when the sibling disappears", async () => {
	await using f = await openDelivery();
	const { h, save } = await setup(f);
	await save(1, Buffer.concat([clip, Buffer.alloc(4 * 65536)]));
	const [row] = await originalStorage(f.db).list(h.row.id);
	const gallery = seedanceOriginalDelivery(f.db, access(h));
	const response = await gallery.downloadCapture(h.row.id, row, signal);
	if (!response?.body) throw Error("No attachment");
	const reader = response.body.getReader();
	expect((await reader.read()).value?.length).toBe(65536);
	await f.db.use((db) => db.run(sql`DELETE FROM gallery_pair_member WHERE position=2`));
	await expect(reader.read()).rejects.toThrow();
});

test.each(models)(
	"%s keeps candidates private and leaves a missing survivor to retirement",
	async (model) => {
		await using f = await openDelivery();
		const { h, prior, row, read, verify } = await pendingReplacement(f, undefined, model);
		const id = h.row.id;
		const gallery = seedanceOriginalDelivery(f.db, access(h), h.tracker.dropLost);
		expect(await gallery.downloadCapture(id, row, signal)).toBeNull();
		expect(await gallery.exportOriginal(id, signal, row)).toBeNull();
		expect(await gallery.exportOriginal(id, signal, prior)).not.toBeNull();
		await verify.finish(row, signal);
		const before = await read();
		expect(before.retirement?.kind).toBe("rejected");
		await unlink(prior.path);
		expect(await gallery.exportOriginal(id, signal, prior)).toBeNull();
		expect(await read()).toEqual(before);
	},
);

test.each(models)(
	"%s restores an identical file on a fresh request and drops a retry only on committed loss",
	async (model) => {
		await using f = await openDelivery();
		const { h, prior, slot, body, save, finish } = await damaged(f, model);
		const sibling = slot.position === 1 ? 2 : 1;
		await save(sibling);
		await finish(sibling);
		const gallery = seedanceOriginalDelivery(f.db, access(h), h.tracker.dropLost);
		const copy = () => gallery.exportOriginal(h.row.id, signal, prior);
		const primary = async () =>
			(await originalStorage(f.db).list(h.row.id)).find((o) => o.position === slot.position);
		await writeFile(`${prior.path}.new`, body);
		await rename(`${prior.path}.new`, prior.path);
		expect(await copy()).toBeNull();
		expect(await copy()).not.toBeNull();
		await unlink(prior.path);
		await f.db.use((db) =>
			db.run(
				sql`CREATE TRIGGER reserve AFTER UPDATE OF available ON gallery_original BEGIN UPDATE image_job SET read_token='reserved',next_read_at=${h.clock() + 30000}; END`,
			),
		);
		expect(await copy()).toBeNull();
		expect(h.tracker.ready(h.row, slot, h.clock())).toBeTrue();
		expect(await primary()).toMatchObject({ available: 1 });
		await f.db.use((db) => db.run(sql`DROP TRIGGER reserve`));
		expect(await copy()).toBeNull();
		expect(h.timers.size).toBe(0);
		expect(h.tracker.ready(h.row, slot, h.clock())).toBeFalse();
		expect(await primary()).toMatchObject({ available: 0 });
	},
);

test.each(["attachment", "export"])(
	"Seedance %s rechecks a digest mismatch despite a matching file identity",
	async (mode) => {
		await using f = await openDelivery();
		const { h, save, finish } = await setup(f);
		await save(1);
		await save(2);
		await finish(2);
		const primary = async () =>
			(await originalStorage(f.db).list(h.row.id)).find((o) => o.position === 1);
		const row = await primary();
		if (!row) throw Error("Missing clip");
		// Simulate incorrect bytes behind an unchanged identity. Keep the authenticated digest.
		await writeFile(row.path, Buffer.alloc(row.size));
		const identity = fileIdentity(await lstat(row.path, { bigint: true }));
		await f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_original SET file_identity=${identity} WHERE revision=${row.revision}`,
			),
		);
		const gallery = seedanceOriginalDelivery(f.db, access(h), h.tracker.dropLost);
		const copy = () => gallery.exportOriginal(h.row.id, signal, row);
		await f.db.use((db) => db.run(sql`UPDATE image_job SET read_token='reserved',next_read_at=-1`));
		expect(await copy()).toBeNull();
		expect(await primary()).toMatchObject({ available: 1 });
		expect(h.timers.size).toBe(1);
		await f.db.use((db) => db.run(sql`UPDATE image_job SET next_read_at=${h.clock()}`));
		if (mode === "attachment") {
			const response = await gallery.downloadCapture(h.row.id, row, signal);
			if (!response) throw Error("No attachment");
			await expect(response.arrayBuffer()).rejects.toThrow("Saved file unavailable.");
		} else expect(await copy()).toBeNull();
		expect(await primary()).toMatchObject({ available: 0 });
		expect(h.timers.size).toBe(0);
	},
);

test("an export counts the copy and legacy video allowance once while a replacement awaits cleanup", async () => {
	await using ordinary = await productionSave();
	await ordinary.start().idle();
	const { f } = ordinary;
	await f.worker?.close();
	const { h, prior, row, verify, charged } = await pendingReplacement(f);
	const gallery = seedanceOriginalDelivery(f.db, access(h));
	const copy = () => gallery.exportOriginal(h.row.id, signal, prior);
	const entry = runtimeEntry(f.db);
	const floor = freeSpaceFloor + BigInt(videoByteLimit + prior.size);
	const space = { ...disk.statfsSync(f.db.directory, { bigint: true }), bsize: 1n, bavail: floor };
	using free = spyOn(disk, "statfsSync").mockReturnValue(space);
	const ordinaryCopy = async () => {
		free.mockReturnValue({
			...space,
			bavail: freeSpaceFloor + BigInt(videoByteLimit + referencePng.length),
		});
		expect(await createGallery(f.db).exportOriginal(ordinary.id, signal)).not.toBeNull();
		free.mockReturnValue(space);
	};
	const before = await charged();
	expect(before).toBeDefined();
	expect(await copy()).not.toBeNull();
	await ordinaryCopy();
	await verify.finish(row, signal);
	free.mockReturnValue({ ...space, bavail: floor - 1n });
	await expect(copy()).rejects.toBeInstanceOf(ScratchFull);
	free.mockReturnValue(space);
	expect(await copy()).not.toBeNull();
	await ordinaryCopy();
	expect(await charged()).toEqual(before);
	expect(entry.pendingDisk).toBe(0n);
});
