import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { providerStore } from "../../db/provider-store";
import { setup } from "../jobs/pair-handoff.fixture";
import { jpeg } from "../media-cleanup/original.fixture";
import type { CaptureRef } from "./captured-original";
import { createGallery } from "./gallery";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { pairVerification } from "./pair-verification";
import { createSlots } from "./slots";

function read(response: Response | null) {
	if (!response) throw Error("No attachment");
	return response.arrayBuffer();
}
const signal = new AbortController().signal;
const frame = await jpeg();
const clip = await fs.readFile(
	new URL("../../../../../tests/fixtures/video/text-frames/2206x946-24.mp4", import.meta.url),
);
const transport = (bytes: Uint8Array) => ({
	resolve: async () => "93.184.216.34",
	request: async () => new Response(new Uint8Array(bytes)),
});

async function captured(f: DeliveryFixture, bytes: Uint8Array = frame, position: 1 | 2 = 2) {
	const h = await setup(f);
	await h.refresh();
	expect(
		await h.jobs.capturePair?.(await h.claim(position, (n) => n === position), transport(bytes)),
	).toBe("saved");
	const [row] = await originalStorage(f.db).list(h.id);
	const ref = { position, revision: row.revision };
	const gallery = () =>
		createGallery(f.db, {
			offlinePair: {
				reading: (id) => !!h.jobs.pairWorker?.reading(id),
				enabled: () => !!h.jobs.pairWorker?.enabled(),
				now: () => h.controls.time,
			},
		});
	const finish = async () => {
		const local = pairVerification(
			f.db,
			() => true,
			() => h.controls.time,
			createSlots(1),
			h.jobs.pairWorker?.readable,
		);
		await local.finish((await local.pending())[0], signal);
	};
	return { h, ref, row, gallery, finish };
}

test("only explicit guarded capture references deliver a private pair member", async () => {
	await using f = await openDelivery();
	const { h, gallery, ref } = await captured(f);
	const g = gallery();
	expect(await createGallery(f.db).downloadCapture(h.id, ref, signal)).toBeNull();
	h.controls.enabled = false;
	expect(await g.downloadCapture(h.id, ref, signal)).toBeNull();
	h.controls.enabled = true;
	for (const bad of [
		null,
		{ ...ref, position: "2" },
		{ ...ref, position: 1 },
		{ ...ref, revision: [ref.revision] },
		{ ...ref, revision: "a".repeat(32) },
	]) {
		expect(await g.downloadCapture(h.id, bad as CaptureRef, signal)).toBeNull();
	}
	expect(await g.originals([h.id])).toBeEmpty();
	expect(await originalStorage(f.db).get(h.id, 2)).toBeNull();
	expect(await g.exportOriginal(h.id, signal)).toBeNull();
	expect(await g.openImage(h.id, signal)).toBeNull();
	expect(await g.remove(h.id)).toBe(false);
	const mutable = { ...ref };
	const response = g.downloadCapture(h.id, mutable, signal);
	mutable.revision = "a".repeat(32);
	const body = await response;
	expect(body?.headers.get("content-disposition")).toEndWith('-2.bin"');
	expect(body?.headers.get("content-type")).toBe("application/octet-stream");
	expect(Buffer.from(await read(body))).toEqual(frame);
	await f.db.use((db) => db.run(sql`UPDATE image_job SET contract=NULL WHERE id=${h.id}`));
	expect(await g.downloadCapture(h.id, ref, signal)).toBeNull();
	await h.jobs.close();
});

test("a pinned attachment survives local publication after key loss but withdrawal fences the last chunk", async () => {
	await using f = await openDelivery();
	const { h, gallery, ref, finish } = await captured(f, clip, 1);
	await h.reopen();
	await providerStore(f.db).remove("toapis");
	await f.db.use(async (db) => {
		await db.run(sql`DELETE FROM provider_inventory`);
		await db.run(sql`UPDATE image_job SET pause_reason='authorization'`);
	});
	h.controls.time = h.controls.expiry;
	const g = gallery();
	const body = await g.downloadCapture(h.id, ref, signal);
	expect(body).not.toBeNull();
	await finish();
	expect(Buffer.from(await read(body))).toEqual(clip);
	const next = await g.downloadCapture(h.id, ref, signal);
	h.controls.enabled = false;
	await expect(read(next)).rejects.toThrow();
	expect(h.controls.reads).toBe(1);
	await h.jobs.close();
});

test("a restored image during attachment verification fails the pinned read and refreshes the next one", async () => {
	await using f = await openDelivery();
	const { h, gallery, ref, row } = await captured(f);
	const g = gallery();
	const open = fs.open;
	let restored = false;
	using _swap = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		if (path === row.path && !restored) {
			restored = true;
			await fs.rm(path);
			await fs.writeFile(path, frame);
		}
		return open(path, ...args);
	});
	const response = await g.downloadCapture(h.id, ref, signal);
	expect(response).not.toBeNull();
	await expect(read(response)).rejects.toThrow();
	expect(restored).toBe(true);
	const fresh = await g.downloadCapture(h.id, ref, signal);
	expect(Buffer.from(await read(fresh))).toEqual(frame);
	await h.jobs.close();
});

test("loss and restore during recovery leave the sibling read intact", async () => {
	await using f = await openDelivery();
	const { h, ref, row, gallery } = await captured(f);
	await h.reopen();
	const g = gallery();
	const delivery = () => g.downloadCapture(h.id, ref, signal);
	const identity = async () => (await originalStorage(f.db).list(h.id))[0].file_identity;
	h.controls.beforeReply = async () => {
		// The persisted reservation can expire before the in-flight reply arrives.
		h.controls.time += 30_000;
		await fs.rm(row.path);
		await expect(read(await delivery())).rejects.toThrow();
		await fs.writeFile(row.path, frame);
		await expect(read(await delivery())).rejects.toThrow();
		expect(await identity()).toBe(row.file_identity);
	};
	await h.jobs.recoverPair?.(h.id);
	expect(h.controls.reads).toBe(2);
	const writer = await h.claim(1);
	expect(await h.jobs.capturePair?.(writer, transport(clip))).toBe("saved");
	await expect(read(await delivery())).rejects.toThrow();
	expect(await identity()).not.toBe(row.file_identity);
	expect(Buffer.from(await read(await delivery()))).toEqual(frame);
	await h.jobs.close();
});

test("every chunk is fenced by the sealed contract without holding the installation during backpressure", async () => {
	await using f = await openDelivery();
	const { h, gallery, ref } = await captured(f, Buffer.concat([frame, Buffer.alloc(196608)]));
	const body = await gallery().downloadCapture(h.id, ref, signal);
	const reader = body?.body?.getReader();
	if (!reader) throw Error("Missing attachment");
	expect((await reader.read()).value?.byteLength).toBe(65536);
	await f.db.use((db) => db.run(sql`UPDATE image_job SET contract=NULL WHERE id=${h.id}`));
	await expect(reader.read()).rejects.toThrow();
	await h.jobs.close();
});
