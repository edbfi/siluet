import { expect, test } from "bun:test";
import { readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { box } from "../../../../../tests/fixtures/video/mp4-boxes";
import { providerStore } from "../../db/provider-store";
import { models } from "../queue/seedance-pair.fixture";
import { createGallery, seedanceDelivery } from "./gallery";
import { pairMedia } from "./media-route";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { frame } from "./pair-verification.fixture";
import { expectRefusedExportBeforeLink } from "./paused-export.fixture";
import { clip, setup } from "./seedance-pair-verification.fixture";

const origin = new URL("http://studio.test");
const access = (h: Awaited<ReturnType<typeof setup>>["h"]) => ({
	now: h.clock,
	enabled: () => h.controls.enabled,
	reading: () => false,
});
const request = (options?: RequestInit) => new Request(origin, options);

test.each(models)("%s serves only verified media after disconnect and restart", async (model) => {
	await using f = await openDelivery();
	const { h, save, finish, calls } = await setup(f, model);
	const id = h.row.id;
	await save(1);
	await save(2);
	const signal = new AbortController().signal;
	const before = seedanceDelivery(f.db, access(h));
	const rows = await originalStorage(f.db).list(id);
	expect(rows).toHaveLength(2);
	for (const { position, revision } of rows) {
		await expect(
			pairMedia({ gallery: before, origin }, id, position, revision, request()),
		).rejects.toMatchObject({ status: 404 });
		expect(await before.exportPairMedia(id, signal, { position, revision })).toBeNull();
		if (position !== 1 && position !== 2) throw Error("Unexpected pair position");
		await finish(position);
	}
	h.tracker.clear();
	await providerStore(f.db).remove("toapis");
	await f.reopenInstallation();
	const gallery = seedanceDelivery(f.db, access(h));
	const happy = createGallery(f.db, { offlinePair: access(h) });
	for (const { position, revision } of rows) {
		const read = (req: Request) => pairMedia({ gallery, origin }, id, position, revision, req);
		await expect(
			pairMedia({ gallery: happy, origin }, id, position, revision, request()),
		).rejects.toMatchObject({ status: 404 });
		const ref = { position, revision };
		expect(await happy.exportPairMedia?.(id, signal, ref)).toBeNull();
		const body = position === 1 ? clip : frame;
		const saved = await gallery.exportPairMedia(id, signal, ref);
		if (!saved) throw Error("No verified export");
		expect(saved.path).toMatch(
			position === 1 ? /siluet-video-.*-1-[a-f0-9-]+\.mp4$/ : /siluet-image-.*-2-[a-f0-9-]+\.jpg$/,
		);
		expect(await readFile(saved.path)).toEqual(Buffer.from(body));
		const header = await read(request({ method: "HEAD" }));
		expect(header.body).toBeNull();
		expect(header.headers.get("content-length")).toBe(String(body.length));
		expect(header.headers.get("content-type")).toBe(position === 1 ? "video/mp4" : "image/jpeg");
		const response = await read(new Request(new URL("?download=1", origin)));
		expect(response.headers.get("content-disposition")).toStartWith("attachment;");
		expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(body));
	}
	expect(calls).toEqual(["/clip", "/frame"]);
	expect(h.controls.posts).toBe(1);
	expect(h.controls.reads).toHaveLength(1);
});

test.each(["source damage", "access withdrawal", "a changed publication"])(
	"Seedance refuses to link a verified export after %s",
	async (change) => {
		await using f = await openDelivery();
		const { h, save, finish } = await setup(f);
		await save(2);
		await finish(2);
		const [row] = await originalStorage(f.db).list(h.row.id);
		const lost: string[] = [];
		const gallery = seedanceDelivery(f.db, access(h), (file) => lost.push(file.revision));
		const copy = () => gallery.exportPairMedia(h.row.id, new AbortController().signal, row);
		await expectRefusedExportBeforeLink(copy, async () => {
			if (change === "source damage") await writeFile(row.path, Buffer.alloc(row.size));
			else if (change === "access withdrawal") h.controls.enabled = false;
			else
				await f.db.use((db) =>
					db.run(sql`UPDATE gallery_pair_member SET saved_at=saved_at+1 WHERE position=2`),
				);
		});
		expect(lost).toEqual(change === "source damage" ? [row.revision] : []);
		expect(await readdir(`${f.db.directory}/exports`)).toBeEmpty();
	},
);

test.each([1, 2] as const)(
	"Seedance playback reports a missing original at position %i once",
	async (position) => {
		await using f = await openDelivery();
		const { h, save, finish } = await setup(f);
		await save(position);
		await finish(position);
		const [row] = await originalStorage(f.db).list(h.row.id);
		const lost: string[] = [];
		const gallery = seedanceDelivery(f.db, access(h), (file) => lost.push(file.revision));
		const read = (method: string) =>
			pairMedia({ gallery, origin }, h.row.id, position, row.revision, request({ method }));
		await unlink(row.path);
		await expect(read("HEAD")).rejects.toMatchObject({ status: 404 });
		expect(lost).toEqual([]);
		await expect(read("GET")).rejects.toMatchObject({ status: 404 });
		expect(lost).toEqual([row.revision]);
		await expect(read("GET")).rejects.toMatchObject({ status: 404 });
		expect(lost).toEqual([row.revision]);
	},
);

async function startRange(f: DeliveryFixture) {
	const { h, save, finish } = await setup(f);
	const bytes = Buffer.concat([clip, box("free", Buffer.alloc(131072))]);
	await save(1, bytes);
	await finish(1);
	const [row] = await originalStorage(f.db).list(h.row.id);
	const gallery = seedanceDelivery(f.db, access(h));
	const read = (opts: RequestInit) =>
		pairMedia({ gallery, origin }, h.row.id, 1, row.revision, request(opts));
	const response = await read({ headers: { range: "bytes=1-131073" } });
	expect(response.status).toBe(206);
	const reader = response.body?.getReader();
	if (!reader) throw Error("No video");
	expect((await reader.read()).value).toEqual(new Uint8Array(bytes.subarray(1, 65537)));
	return { bytes, row, reader, read, save, finish };
}

test("Seedance stops a range when an identical copy replaces the clip between chunks", async () => {
	await using f = await openDelivery();
	const { bytes, row, reader } = await startRange(f);
	const replacement = `${row.path}.new`;
	await writeFile(replacement, bytes);
	await rename(replacement, row.path);
	await expect(reader.read()).rejects.toThrow("Saved file unavailable.");
});

test("Seedance refuses HappyWan-only video dimensions and duration, including mid-range", async () => {
	await using f = await openDelivery();
	const { bytes, reader, read, save, finish } = await startRange(f);
	await save(2);
	await finish(2);
	expect((await reader.read()).value).toEqual(new Uint8Array(bytes.subarray(65537, 131073)));
	for (const [width, height, ms] of [
		[96, 64, 16001],
		[1921, 810, 16000],
		[1920, 1081, 16000],
	]) {
		await f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_pair_member SET width=${width},height=${height},duration_ms=${ms} WHERE position=1`,
			),
		);
		if (ms > 16000) await expect(reader.read()).rejects.toThrow();
		await expect(read({ method: "HEAD" })).rejects.toMatchObject({ status: 404 });
	}
});

test("a Seedance frame and original share read slots while HEAD stays available", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await setup(f);
	await save(2);
	await finish(2);
	const [row] = await originalStorage(f.db).list(h.row.id);
	const gallery = seedanceDelivery(f.db, access(h));
	const read = (opts?: RequestInit) =>
		pairMedia({ gallery, origin }, h.row.id, 2, row.revision, request(opts));
	const pause = new AbortController();
	const image = await read({ signal: pause.signal });
	const second = await read({ signal: pause.signal });
	try {
		let resolved = false;
		const pending = gallery.downloadCapture(h.row.id, row, pause.signal).then((result) => {
			resolved = true;
			return result;
		});
		// Queue HEAD behind any lookup admitted by an immediately available permit.
		await Promise.resolve();
		expect((await read({ method: "HEAD" })).status).toBe(200);
		expect(resolved).toBeFalse();
		expect(Buffer.from(await image.arrayBuffer())).toEqual(frame);
		const original = await pending;
		if (!original) throw Error("No attachment");
		expect(Buffer.from(await original.arrayBuffer())).toEqual(frame);
	} finally {
		pause.abort();
		await expect(second.arrayBuffer()).rejects.toThrow();
	}
});
