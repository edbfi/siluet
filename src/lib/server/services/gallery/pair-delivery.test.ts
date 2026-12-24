import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { providerStore } from "../../db/provider-store";
import { setup } from "../jobs/pair-handoff.fixture";
import { jpeg } from "../media-cleanup/original.fixture";
import { type CaptureRef, capturedSource } from "./captured-original";
import { createGallery, seedanceOriginalDelivery } from "./gallery";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { pairSource } from "./pair-delivery";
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
			h.jobs.pairWorker?.readableReplacement,
		);
		await local.finish((await local.pending())[0], signal);
	};
	return { h, ref, row, gallery, finish };
}

test("only explicit guarded capture references deliver a private pair member", async () => {
	await using f = await openDelivery();
	const { h, gallery, ref } = await captured(f);
	const g = gallery();
	const seedance = seedanceOriginalDelivery(f.db, {
		reading: () => false,
		enabled: () => true,
		now: () => h.controls.time,
	});
	expect(await seedance.downloadCapture(h.id, ref, signal)).toBeNull();
	expect(await seedance.exportOriginal(h.id, signal, ref)).toBeNull();
	expect(await createGallery(f.db).downloadCapture(h.id, ref, signal)).toBeNull();
	expect(await createGallery(f.db).exportOriginal(h.id, signal, ref)).toBeNull();
	h.controls.enabled = false;
	expect(await g.downloadCapture(h.id, ref, signal)).toBeNull();
	expect(await g.exportOriginal(h.id, signal, ref)).toBeNull();
	h.controls.enabled = true;
	for (const bad of [
		null,
		{ ...ref, position: "2" },
		{ ...ref, position: 1 },
		{ ...ref, revision: [ref.revision] },
		{ ...ref, revision: "a".repeat(32) },
	]) {
		expect(await g.downloadCapture(h.id, bad as CaptureRef, signal)).toBeNull();
		expect(await g.exportOriginal(h.id, signal, bad as CaptureRef)).toBeNull();
	}
	expect(await g.originals([h.id])).toBeEmpty();
	expect(await originalStorage(f.db).get(h.id, 2)).toBeNull();
	expect(await g.exportOriginal(h.id, signal)).toBeNull();
	expect(await g.openImage(h.id, signal)).toBeNull();
	expect(await g.remove(h.id)).toBe(false);
	expect(await g.removeOriginals(h.id, "remove")).toBe(false);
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

test("an ordinary Gallery collision withdraws pair detail, attachments and open publications", async () => {
	await using f = await openDelivery();
	const { h, gallery, ref, finish } = await captured(f);
	await finish();
	if (!h.jobs.pairWorker) throw Error("missing pair access");
	const access = { ...h.jobs.pairWorker, now: () => h.controls.time };
	const original = () => capturedSource(f.db, h.id, ref, signal, { offlinePair: access });
	const saved = () => pairSource(f.db, h.id, ref, signal, access, "verified");
	const attachment = await original();
	const preview = await saved();
	if (!attachment || !("pair" in attachment) || !preview) throw Error("missing pair sources");
	await f.db.use((db) =>
		db.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
			VALUES(${h.id},'deleting','image/jpeg',1,1,1,'x',1)`),
	);
	for (const source of [attachment, preview]) {
		expect(await source.publish(async () => true)).toBeNull();
		expect(await source.publish(async () => true, true)).toBeNull();
	}
	expect(await original()).toBeNull();
	expect(await saved()).toBeNull();
	expect(await gallery().pairDetail?.(h.id, signal)).toBeNull();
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
	const saved = await g.exportOriginal(h.id, signal, ref);
	if (!saved) throw Error("Offline clip unavailable");
	expect(await fs.readFile(saved.path)).toEqual(clip);
	const next = await g.downloadCapture(h.id, ref, signal);
	h.controls.enabled = false;
	await expect(read(next)).rejects.toThrow();
	expect(h.controls.reads).toBe(1);
	await h.jobs.close();
});

test.each(["attachment", "export"])(
	"a restored image during %s fails the pinned read and refreshes the next one",
	async (mode) => {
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
		if (mode === "export") {
			expect(await g.exportOriginal(h.id, signal, ref)).toBeNull();
			const saved = await g.exportOriginal(h.id, signal, ref);
			if (!saved) throw Error("Fresh capture unavailable");
			expect(await fs.readFile(saved.path)).toEqual(frame);
		} else {
			const response = await g.downloadCapture(h.id, ref, signal);
			expect(response).not.toBeNull();
			await expect(read(response)).rejects.toThrow();
			const fresh = await g.downloadCapture(h.id, ref, signal);
			expect(Buffer.from(await read(fresh))).toEqual(frame);
		}
		expect(restored).toBe(true);
		await h.jobs.close();
	},
);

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

test("the unsupported primary exports byte for byte, and only published copies survive a later withdrawal or loss", async () => {
	await using f = await openDelivery();
	const bytes = await jpeg({ orientation: 6 });
	const { h, ref, row, gallery, finish } = await captured(f, bytes);
	await finish();
	expect((await originalStorage(f.db).list(h.id))[0].classification).toBe("unsupported");
	const g = gallery();
	const mutable = { ...ref };
	const first = g.exportOriginal(h.id, signal, mutable);
	mutable.position = 1;
	const saved = await first;
	if (!saved) throw Error("No saved export");
	expect(saved.path).toMatch(/-2-[a-f0-9-]+\.bin$/);
	const open = fs.open;
	let action: "disable" | "remove" | "change" | "sync" = "sync";
	using _late = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		const file = await open(path, ...args);
		if (!String(path).includes("/exports/.siluet-")) return file;
		if (args[0] === "wx") {
			if (action === "sync")
				file.sync = async () => {
					throw Error("Destination sync failed.");
				};
		} else {
			const close = file.close.bind(file);
			file.close = async () => {
				await close();
				if (action === "change") await fs.appendFile(path, "changed");
				else if (action === "disable") h.controls.enabled = false;
				else await fs.rm(row.path, { force: true });
			};
		}
		return file;
	});
	await expect(g.exportOriginal(h.id, signal, ref)).rejects.toThrow("Destination sync failed.");
	action = "change";
	await expect(g.exportOriginal(h.id, signal, ref)).rejects.toThrow("The export copy changed.");
	action = "disable";
	expect(await g.exportOriginal(h.id, signal, ref)).toBeNull();
	expect(h.controls.enabled).toBe(false);
	h.controls.enabled = true;
	action = "remove";
	expect(await g.exportOriginal(h.id, signal, ref)).toBeNull();
	expect((await originalStorage(f.db).list(h.id))[0].available).toBe(0);
	expect(await fs.readFile(saved.path)).toEqual(bytes);
	expect(await fs.readdir(`${f.db.directory}/exports`)).toHaveLength(1);
	await h.jobs.close();
});
