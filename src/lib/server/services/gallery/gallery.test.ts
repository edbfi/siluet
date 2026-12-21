import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import {
	chmod,
	copyFile,
	mkdir,
	open,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { standardProfile } from "../../../shared/gallery/limits";
import { providerStore } from "../../db/provider-store";
import {
	openRuntimeInstallation,
	type RuntimeInstallation,
	runtimeEntry,
} from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { freeSpaceFloor, reserveDisk } from "../media-staging/disk-space";
import { createScratchPool, ScratchFull } from "../media-staging/scratch";
import { videoByteLimit } from "../video-media/limits";
import { verifyVideoFile } from "../video-media/verify-video";
import { exportOriginal } from "./export-route";
import { checkMember } from "./file-integrity";
import { createGallery } from "./gallery";
import { imageResponse } from "./image-response";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";
import { verifyImage } from "./verify-image";

let directory: string;
let installation: RuntimeInstallation;
let gallery: ReturnType<typeof createGallery>;
const jobId = "16759492-59c3-41fe-8334-46e01dd75ffe";
const galleryFiles = async () =>
	(await readdir(directory)).filter((name) => name.startsWith("gallery-"));
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

beforeEach(async () => {
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-key", Date.now(), true, 0);
	gallery = createGallery(installation);
});
afterEach(async () => {
	await installation?.close();
	await rm(directory, { recursive: true, force: true });
});

/** A completed job whose save intent this test claims, as the worker would. */
async function claim(id = jobId, model = "seedream-5.5") {
	await installation.use((db) =>
		db.run(sql`INSERT OR IGNORE INTO image_job
			(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,video_terms)
			VALUES (${id},${id},'poyo',1,'{}','completed',${model},0,120000,${model === "h3-max" ? "[]" : null})`),
	);
	await installation.use((db) =>
		db.run(
			sql`UPDATE image_job SET save_due=COALESCE(save_due,0) WHERE id=${id} AND save_hold IS NULL`,
		),
	);
	const token = crypto.randomUUID();
	return (await saveIntentStore(installation).claim(id, token, Date.now())) ? token : null;
}
const intent = (id = jobId) =>
	installation.use((db) =>
		db.get(sql`SELECT save_due, save_hold, save_attempt, save_tries FROM image_job WHERE id=${id}`),
	);
async function publishImage(token: string | null, id = jobId) {
	return galleryStorage(installation).publish(
		id,
		token ?? "",
		referencePng,
		await verifyImage(referencePng),
	);
}
async function publishVideo(token: string | null, id = jobId) {
	const storage = galleryStorage(installation);
	const path = storage.scratchPath(token ?? crypto.randomUUID());
	const bytes = h264Aac();
	await writeFile(path, bytes, { mode: 0o600 });
	try {
		return await storage.publishVideo(id, path, token ?? "", {
			...(await verifyVideoFile(path, null)),
			size: bytes.length,
			digest: digest(bytes),
		});
	} finally {
		await rm(path, { force: true });
	}
}

test("a claimed save publishes one original image, then restart and removal stay offline", async () => {
	const token = await claim();
	const [first, second] = await Promise.all([publishImage(token), publishImage(token)]);
	expect([first, second].sort()).toEqual(["fenced", "saved"]);
	expect(await intent()).toEqual({
		save_due: null,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
	expect((await gallery.list()).map((entry) => entry.jobId)).toEqual([jobId]);
	// Each entry carries its saved size, which an image download reserves in the tab.
	expect(await gallery.list()).toMatchObject([{ jobId, size: referencePng.length }]);
	expect(await gallery.get(jobId)).toMatchObject({ jobId, size: referencePng.length });
	expect(await galleryFiles()).toHaveLength(1);
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	const offline = createGallery(installation);
	await offline.recover();
	expect((await galleryStorage(installation).read(jobId))?.bytes).toEqual(referencePng);
	expect(await offline.remove(jobId)).toBe(true);
	// A second confirmation from a stale tab also returns to Gallery.
	expect(await offline.remove(jobId)).toBe(true);
	expect(await intent()).toMatchObject({ save_hold: "removed", save_due: null });
	await offline.recover();
	expect(await offline.list()).toEqual([]);
	expect(await galleryFiles()).toEqual([]);
});

test("an existing publication still clears the intent", async () => {
	expect(await publishImage(await claim())).toBe("saved");
	await installation.use((db) => db.run(sql`DELETE FROM gallery_image WHERE job_id=${jobId}`));
	const token = await claim();
	await installation.use((db) =>
		db.run(sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
			VALUES (${jobId},'saved','image/png',1,1,${referencePng.length},${digest(referencePng)},1)`),
	);
	expect(await publishImage(token)).toBe("saved");
	expect(await intent()).toEqual({
		save_due: null,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
});

test("Remove fences an image or video attempt, and Download again saves under a new claim", async () => {
	for (const [id, model, publish] of [
		["image", "seedream-5.5", publishImage],
		["video", "h3-max", publishVideo],
	] as const) {
		const old = await claim(id, model);
		await gallery.remove(id);
		expect(await publish(old, id), id).toBe("fenced");
		expect(await gallery.get(id)).toBeNull();
		expect(await intent(id)).toEqual({
			save_due: null,
			save_hold: "removed",
			save_attempt: null,
			save_tries: 0,
		});
		expect(await saveIntentStore(installation).retry(id, Date.now(), async () => false)).toBe(true);
		const fresh = await claim(id, model);
		expect(await publish(old, id), id).toBe("fenced");
		expect(await publish(fresh, id), id).toBe("saved");
		expect((await gallery.get(id))?.available).toBe(true);
	}
	expect((await readdir(directory)).filter((name) => name.endsWith(".part"))).toEqual([]);
});

test("a key replaced before publication fences the attempt", async () => {
	const token = await claim();
	await providerStore(installation).save("poyo", "replacement", Date.now(), true, 1);
	expect(await publishImage(token)).toBe("fenced");
	expect(await gallery.list()).toEqual([]);
	expect(await intent()).toMatchObject({ save_attempt: token, save_due: 0 });
});

test("a failed directory sync publishes no Gallery row", async () => {
	const token = await claim();
	const probe = await open(directory, "r");
	const proto = Object.getPrototypeOf(probe);
	await probe.close();
	const syncFile = proto.sync;
	const sync = spyOn(proto, "sync").mockImplementation(async function (this: typeof probe) {
		if ((await this.stat()).isDirectory())
			throw Object.assign(new Error("Fixture directory sync failed"), { code: "EIO" });
		return syncFile.apply(this);
	});
	try {
		await expect(publishImage(token)).rejects.toThrow("Fixture directory sync failed");
	} finally {
		sync.mockRestore();
	}
	expect(await gallery.list()).toEqual([]);
	expect(await galleryFiles()).toEqual([]);
	expect(await installation.use((db) => db.all(sql`SELECT job_id FROM gallery_image`))).toEqual([]);
	expect(await intent()).toMatchObject({ save_attempt: token, save_due: 0 });
});

test("recovery discards unindexed writes and video scratch and finishes interrupted deletion", async () => {
	await publishImage(await claim());
	const orphan = join(directory, `gallery-${"a".repeat(64)}`);
	await writeFile(orphan, "partial");
	const leftover = `video-${crypto.randomUUID()}.part`;
	const stuck = `video-${crypto.randomUUID()}.part`;
	await writeFile(join(directory, leftover), "incomplete");
	await mkdir(join(directory, stuck, "child"), { recursive: true });
	await installation.use((db) =>
		db.run(sql`UPDATE gallery_image SET state='deleting' WHERE job_id=${jobId}`),
	);
	const logged = spyOn(console, "error").mockImplementation(() => {});
	try {
		await gallery.recover();
		expect(logged.mock.calls).toEqual([[`Unable to remove leftover video scratch ${stuck}.`]]);
	} finally {
		logged.mockRestore();
	}
	expect(await gallery.list()).toEqual([]);
	expect(await galleryFiles()).toEqual([]);
	expect((await readdir(directory)).filter((name) => name.endsWith(".part"))).toEqual([stuck]);
});

test("missing saved files show as unavailable and save again only through Download again", async () => {
	await publishImage(await claim());
	const [filename] = await galleryFiles();
	await rm(join(directory, filename));
	expect(await gallery.list()).toMatchObject([{ jobId, available: false }]);
	expect(await galleryStorage(installation).read(jobId)).toBeNull();
	expect(await claim()).toBeNull();
	expect(
		await saveIntentStore(installation).retry(
			jobId,
			Date.now(),
			galleryStorage(installation).retireUnavailableFile,
		),
	).toBe(true);
	expect(await publishImage(await claim())).toBe("saved");
	expect(await gallery.list()).toMatchObject([{ jobId, available: true }]);
});

test("startup preserves an unavailable entry whether removal of its old file succeeds or fails", async () => {
	await publishImage(await claim());
	const [name] = await galleryFiles();
	await rm(join(directory, name));
	await gallery.list();
	await writeFile(join(directory, name), "partial repair");
	const unlink = fs.rm;
	{
		using _unlink = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (typeof path === "string" && basename(path) === name) throw new Error("Unlink refused");
			return unlink(path, options);
		});
		await gallery.recover();
		expect(await galleryFiles()).toEqual([name]);
		expect(await gallery.list()).toMatchObject([{ jobId, available: false }]);
	}
	await gallery.recover();
	expect(await galleryFiles()).toEqual([]);
	expect(await gallery.list()).toMatchObject([{ jobId, available: false }]);
});

test("video identity reconciliation leaves the installation connection available", async () => {
	const bytes = await readFile(
		join(import.meta.dir, "../../../../../tests/fixtures/video/silent.mp4"),
	);
	const path = join(directory, `gallery-${digest(jobId)}`);
	await writeFile(path, bytes);
	await installation.use((db) =>
		db.run(sql`INSERT INTO gallery_image
		(job_id,state,mime,width,height,size,digest,saved_at,duration,file_identity)
		VALUES (${jobId},'saved','video/mp4',320,240,${bytes.length},${digest(bytes)},1,2,'previous-identity')`),
	);

	const probe = await open(path);
	const proto = Object.getPrototypeOf(probe);
	await probe.close();
	const readBytes = proto.read;
	for (const action of ["list", "get", "openVideo"] as const) {
		await copyFile(path, `${path}.restore`);
		await rename(`${path}.restore`, path);
		expect(await gallery.openVideo(jobId, true)).toBeNull();
		let connectionAvailable = false;
		const read = spyOn(proto, "read").mockImplementationOnce(async function (
			this: typeof probe,
			...args: unknown[]
		) {
			connectionAvailable = await Promise.race([
				installation.use(async () => true),
				new Promise<false>((resolve) => setImmediate(() => resolve(false))),
			]);
			return readBytes.apply(this, args);
		});
		try {
			if (action === "list") expect(await gallery.list()).toMatchObject([{ available: true }]);
			if (action === "get") expect(await gallery.get(jobId)).toMatchObject({ available: true });
			if (action === "openVideo") {
				const video = await gallery.openVideo(jobId);
				try {
					expect(await video?.handle.readFile()).toEqual(bytes);
				} finally {
					await video?.handle.close();
				}
			}
			expect(connectionAvailable).toBe(true);
		} finally {
			read.mockRestore();
		}
		const rebound = await gallery.openVideo(jobId, true);
		expect(rebound).not.toBeNull();
		await rebound?.handle.close();
	}
	await copyFile(path, `${path}.restore`);
	await rename(`${path}.restore`, path);
	await gallery.recover();
	const recovered = await gallery.openVideo(jobId, true);
	expect(recovered).not.toBeNull();
	await recovered?.handle.close();
	await chmod(path, 0o400);
	expect(await gallery.openVideo(jobId, true)).toBeNull();
	expect((await gallery.get(jobId))?.available).toBe(true);
	await chmod(path, 0o600);
	await writeFile(path, Buffer.alloc(bytes.length));
	expect(await gallery.openVideo(jobId)).toBeNull();
	expect((await gallery.get(jobId))?.available).toBe(false);
});

/** Publish `count` saved images, each a distinct job, and return their IDs. */
async function savedImages(count: number) {
	const ids = Array.from({ length: count }, () => crypto.randomUUID());
	for (const id of ids) expect(await publishImage(await claim(id), id)).toBe("saved");
	return ids;
}
const live = () => new AbortController().signal;
/** Wait until `done()` holds, then a little longer so nothing past it can slip in. */
async function until(done: () => boolean) {
	for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5);
	await Bun.sleep(25);
}

test("the thumbnail is an oriented private WebP, separate from the unchanged original", async () => {
	const source = await sharp({
		create: { width: 300, height: 800, channels: 4, background: "#23456780" },
	})
		.withMetadata({ orientation: 6 })
		.png()
		.toBuffer();
	const token = await claim();
	expect(
		await galleryStorage(installation).publish(
			jobId,
			token ?? "",
			source,
			await verifyImage(source),
		),
	).toBe("saved");
	const tile = (await gallery.thumbnail(jobId, live()))?.bytes;
	if (!tile) throw new Error("Missing thumbnail");
	expect(tile.length).toBeLessThanOrEqual(256 * 1024);
	const info = await sharp(tile).metadata();
	expect(info).toMatchObject({ format: "webp", width: 400, height: 300, hasAlpha: true });
	expect(info.exif).toBeUndefined();
	const image = await gallery.openImage(jobId, live());
	expect(image?.bytes).toEqual(source);
	image?.release();
	await gallery.remove(jobId);
	expect(await gallery.thumbnail(jobId, live())).toBeNull();
});

test("only a full image waits for a canceled cover, and leaving during that wait preserves the file", async () => {
	const path = join(directory, "member");
	await writeFile(path, referencePng);
	const member = { size: referencePng.length, digest: digest(referencePng) };
	const request = new AbortController();
	const wait = async () => {
		await Promise.resolve();
		request.abort(new Error("Left Gallery"));
	};
	const read = (retain: boolean) =>
		checkMember(path, member, member.size, retain, request.signal, undefined, wait);
	expect((await read(false))?.bytes).toBeNull();
	await expect(read(true)).rejects.toThrow("Left Gallery");
	expect((await checkMember(path, member, member.size, true))?.bytes).toEqual(referencePng);
});

test("waiting thumbnails leave a reader for originals and wait for Save to release the decoder", async () => {
	const verification = createSlots(1);
	gallery = createGallery(installation, { verification });
	const [first, second, third] = await savedImages(3);
	const held = await Promise.all([
		gallery.openImage(first, live()),
		gallery.openImage(second, live()),
	]);
	const abort = new AbortController();
	const decode = spyOn(verification, "run");
	const queued = gallery.thumbnail(first, abort.signal);
	await Bun.sleep(0);
	expect(verification.held()).toBe(0);
	const release = await verification.take(live());
	held[0]?.release();
	await until(() => decode.mock.calls.length > 0);
	expect(decode).toHaveBeenCalledTimes(1);
	held[1]?.release();
	const waiting = gallery.thumbnail(second, live());
	const image = await gallery.openImage(third, live());
	expect(image?.bytes).toEqual(referencePng);
	image?.release();
	abort.abort();
	await expect(queued).rejects.toBe(abort.signal.reason);
	release();
	const tile = (await waiting)?.bytes;
	if (!tile) throw new Error("Missing thumbnail");
	expect(await sharp(tile).metadata()).toMatchObject({ format: "webp", width: 1, height: 1 });
	expect(verification.held()).toBe(0);
});

test("the Gallery hands out image bytes only under a read permit", () => {
	expect(gallery).not.toHaveProperty("read");
	expect(gallery).toHaveProperty("openImage");
});

test("one stalled reader holds one permit while other reads proceed through the other", async () => {
	const [stalled, ...others] = await savedImages(4);
	const held = await gallery.openImage(stalled, live());
	expect(held).toMatchObject({ mime: "image/png", size: referencePng.length });
	for (const id of others) {
		const image = await gallery.openImage(id, live());
		expect(image?.bytes).toEqual(referencePng);
		image?.release();
	}
	held?.release();
});

test("six concurrent reads never hold more than two buffers, and each body matches its saved file", async () => {
	const ids = await savedImages(6);
	let holding = 0;
	let peak = 0;
	const responses = ids.map(async (id) => {
		const image = await gallery.openImage(id, live());
		if (!image) throw new Error("Expected a saved image.");
		peak = Math.max(peak, ++holding);
		const release = image.release;
		image.release = () => {
			holding--;
			release();
		};
		return imageResponse(image, new URL(`http://studio.test/gallery/${id}/media`), "a.png");
	});
	await until(() => holding === 2);
	expect(holding).toBe(2);
	for (const response of responses) {
		const answer = await response;
		const body = Buffer.from(await answer.arrayBuffer());
		expect(answer.headers.get("x-siluet-length")).toBe(String(body.length));
		expect(digest(body)).toBe(digest(referencePng));
	}
	expect([peak, holding]).toEqual([2, 0]);
});

test("a finished or cancelled body releases its permit and drops its buffer", async () => {
	const [first, second, third] = await savedImages(3);
	const url = new URL("http://studio.test/gallery/x/media");
	const finished = await gallery.openImage(first, live());
	const cancelled = await gallery.openImage(second, live());
	if (!finished || !cancelled) throw new Error("Expected saved images.");
	let admitted = false;
	const waiting = gallery.openImage(third, live()).then((image) => {
		admitted = true;
		return image;
	});
	await (await imageResponse(finished, url, "a.png")).arrayBuffer();
	expect(finished.bytes).toBeNull();
	await until(() => admitted);
	expect(admitted).toBe(true);
	await imageResponse(cancelled, url, "a.png").body?.cancel();
	expect(cancelled.bytes).toBeNull();
	(await waiting)?.release();
	// Both permits are free again.
	const again = await Promise.all([first, second].map((id) => gallery.openImage(id, live())));
	for (const image of again) image?.release();
});

test("an aborted request cancels its queued wait for a permit", async () => {
	const ids = await savedImages(3);
	const held = await Promise.all(ids.slice(0, 2).map((id) => gallery.openImage(id, live())));
	const request = new AbortController();
	const queued = gallery.openImage(ids[2], request.signal);
	request.abort(new Error("The client went away."));
	await expect(queued).rejects.toThrow("The client went away.");
	for (const image of held) image?.release();
	const next = await gallery.openImage(ids[2], live());
	expect(next?.bytes).toEqual(referencePng);
	next?.release();
});

test("a permit handed to an aborted request, or held while its request aborts during the read, is released", async () => {
	const ids = await savedImages(3);
	const probe = await open(directory, "r");
	const proto = Object.getPrototypeOf(probe);
	await probe.close();
	const readFileBytes = proto.readFile;
	const signals: unknown[] = [];
	let onRead = () => {};
	const read = spyOn(proto, "readFile").mockImplementation(async function (
		this: typeof probe,
		...args: unknown[]
	) {
		signals.push((args[0] as { signal?: AbortSignal } | undefined)?.signal);
		onRead();
		return readFileBytes.apply(this, args);
	});
	try {
		const [first, second] = await Promise.all(
			ids.slice(0, 2).map((id) => gallery.openImage(id, live())),
		);
		read.mockClear();
		const handed = new AbortController();
		const queued = gallery.openImage(ids[2], handed.signal);
		// The permit passes to the queued request just as it aborts: its file is never read.
		first?.release();
		handed.abort(new Error("The client went away."));
		await expect(queued).rejects.toThrow("The client went away.");
		expect(read).not.toHaveBeenCalled();
		second?.release();

		// A request that aborts during the read stops the read itself, with the request's reason.
		const reading = new AbortController();
		signals.length = 0;
		onRead = () => reading.abort(new Error("The client left mid-read."));
		await expect(gallery.openImage(ids[0], reading.signal)).rejects.toThrow(
			"The client left mid-read.",
		);
		expect(signals).toEqual([reading.signal]);
		onRead = () => {};
	} finally {
		read.mockRestore();
	}
	// Both permits are free, and the aborted read left the image available.
	const again = await Promise.all(ids.slice(0, 2).map((id) => gallery.openImage(id, live())));
	expect(again.map((image) => image?.bytes)).toEqual([referencePng, referencePng]);
	for (const image of again) image?.release();
});

test("an image read leaves the installation connection free during file I/O", async () => {
	const [id] = await savedImages(1);
	const probe = await open(directory, "r");
	const proto = Object.getPrototypeOf(probe);
	await probe.close();
	const readFileBytes = proto.readFile;
	let connectionAvailable = false;
	const read = spyOn(proto, "readFile").mockImplementation(async function (
		this: typeof probe,
		...args: unknown[]
	) {
		connectionAvailable = await Promise.race([
			installation.use(async () => true),
			new Promise<false>((resolve) => setImmediate(() => resolve(false))),
		]);
		return readFileBytes.apply(this, args);
	});
	try {
		const image = await gallery.openImage(id, live());
		expect(image?.bytes).toEqual(referencePng);
		image?.release();
		expect(connectionAvailable).toBe(true);
	} finally {
		read.mockRestore();
	}
});

test("HEAD checks the row and the file size and reads no file body", async () => {
	const [id, missing] = await savedImages(2);
	const probe = await open(directory, "r");
	const proto = Object.getPrototypeOf(probe);
	await probe.close();
	const reads = [spyOn(proto, "read"), spyOn(proto, "readFile")];
	try {
		expect(await gallery.headImage(id)).toEqual({ mime: "image/png", size: referencePng.length });
		await rm(join(directory, `gallery-${digest(missing)}`));
		expect(await gallery.headImage(missing)).toBeNull();
		expect(await gallery.headImage(crypto.randomUUID())).toBeNull();
		for (const spy of reads) expect(spy).not.toHaveBeenCalled();
	} finally {
		for (const spy of reads) spy.mockRestore();
	}
	expect((await gallery.get(missing))?.available).toBe(false);
});

test("host exports survive restart and Remove, while only interrupted copies are swept", async () => {
	await publishImage(await claim());
	await publishVideo(await claim("clip", "h3-max"), "clip");
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	gallery = createGallery(installation);
	await gallery.recover();
	const root = join(directory, "exports");
	const [photo, clip] = await Promise.all([
		gallery.exportOriginal(jobId, live()),
		gallery.exportOriginal("clip", live()),
	]);
	if (!photo || !clip) throw new Error("Missing export");
	expect(photo.path).toStartWith(join(root, "siluet-image-"));
	expect(photo.path).toEndWith(".png");
	expect(clip.path).toStartWith(join(root, "siluet-video-"));
	expect(clip.path).toEndWith(".mp4");
	expect((await fs.stat(root)).mode & 0o777).toBe(0o700);
	expect((await fs.stat(clip.path)).mode & 0o777).toBe(0o600);
	expect(await gallery.exportOriginal(jobId, live(), 1)).toBeNull();
	const another = await gallery.exportOriginal(jobId, live());
	expect(another?.path).not.toBe(photo.path);
	await gallery.remove(jobId);
	await gallery.remove("clip");
	await writeFile(join(root, `.siluet-${crypto.randomUUID()}.part`), "unfinished");
	await writeFile(join(root, "unrelated.part"), "owner file");
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	gallery = createGallery(installation);
	await gallery.recover();
	expect(await readFile(photo.path)).toEqual(referencePng);
	expect(await readFile(clip.path)).toEqual(h264Aac());
	expect(await readdir(root)).toHaveLength(4);
	expect(await gallery.exportOriginal(jobId, live())).toBeNull();
});

test("export does not overwrite existing names, follow a linked directory or publish damaged bytes", async () => {
	await publishImage(await claim());
	const root = join(directory, "exports");
	await fs.symlink(directory, root);
	await gallery.recover();
	await expect(gallery.exportOriginal(jobId, live())).rejects.toThrow();
	await fs.unlink(root);
	const nonce = crypto.randomUUID();
	using _fixed = spyOn(crypto, "randomUUID").mockReturnValue(nonce);
	const saved = await gallery.exportOriginal(jobId, live());
	if (!saved) throw new Error("Missing copy");
	await writeFile(saved.path, "owner file");
	await expect(gallery.exportOriginal(jobId, live())).rejects.toThrow();
	expect(await readFile(saved.path, "utf8")).toBe("owner file");
	await writeFile(join(directory, (await galleryFiles())[0]), Buffer.alloc(referencePng.length));
	expect(await gallery.exportOriginal(jobId, live())).toBeNull();
	expect(await readdir(root)).toEqual([basename(saved.path)]);
	expect((await gallery.get(jobId))?.available).toBe(false);
});

test("aborting or removing during a bounded export never commits a partial copy", async () => {
	await publishImage(await claim());
	const root = join(directory, "exports");
	const abort = new AbortController();
	const proto = await fileHandleMethods();
	const original = proto.writeFile;
	using _write = spyOn(proto, "writeFile").mockImplementation(async function (
		this: typeof proto,
		...args
	) {
		await original.apply(this, args);
		if (!abort.signal.aborted) abort.abort();
		else await gallery.remove(jobId);
	});
	await expect(gallery.exportOriginal(jobId, abort.signal)).rejects.toThrow();
	expect(runtimeEntry(installation).pendingDisk).toBe(0n);
	expect(await readdir(root)).toEqual([]);
	expect(await gallery.exportOriginal(jobId, live())).toBeNull();
	expect(runtimeEntry(installation).pendingDisk).toBe(0n);
	expect(await readdir(root)).toEqual([]);
});

async function fileHandleMethods() {
	const probe = await open(directory);
	await probe.close();
	return Object.getPrototypeOf(probe) as typeof probe;
}

test("a transient short read while opening a saved image leaves the image available", async () => {
	await publishImage(await claim());
	const path = join(directory, (await galleryFiles())[0]);
	const proto = await fileHandleMethods();
	const read = proto.readFile;
	using _read = spyOn(proto, "readFile").mockImplementationOnce(async function (
		this: typeof proto,
		...args: unknown[]
	) {
		// Avoid a same-tick truncate and restore on filesystems with coarse timestamps.
		await Bun.sleep(20);
		await fs.truncate(path);
		const bytes = await Reflect.apply(read, this, args);
		await writeFile(path, referencePng);
		return bytes;
	});
	await expect(gallery.openImage(jobId, live())).rejects.toThrow("changed during verification");
	expect((await gallery.get(jobId))?.available).toBe(true);
	const image = await gallery.openImage(jobId, live());
	expect(image?.bytes).toEqual(referencePng);
	image?.release();
});

test.each(["image", "video"])(
	"metadata changes during %s export are retryable and preserve the original",
	async (kind) => {
		const video = kind === "video";
		if (video) await publishVideo(await claim(jobId, "h3-max"));
		else await publishImage(await claim());
		const path = join(directory, (await galleryFiles())[0]);
		const proto = await fileHandleMethods();
		const write = proto.writeFile;
		using _write = spyOn(proto, "writeFile").mockImplementationOnce(async function (
			this: typeof proto,
			...args
		) {
			await write.apply(this, args);
			// Give filesystems with coarse timestamps a distinct ctime.
			await Bun.sleep(20);
			await chmod(path, 0o400);
		});
		await expect(gallery.exportOriginal(jobId, live())).rejects.toThrow(
			"changed during verification",
		);
		expect(await readdir(join(directory, "exports"))).toEqual([]);
		expect((await gallery.get(jobId))?.available).toBe(true);
		const saved = await gallery.exportOriginal(jobId, live());
		if (!saved) throw new Error("Missing export");
		expect(await readFile(saved.path)).toEqual(video ? h264Aac() : referencePng);
	},
);

test("replacing an intact original at the final export check is retryable", async () => {
	await publishImage(await claim());
	const path = join(directory, (await galleryFiles())[0]);
	const replacement = join(directory, "replacement");
	await copyFile(path, replacement);
	const proto = await fileHandleMethods();
	const close = proto.close;
	using _close = spyOn(proto, "close").mockImplementationOnce(async function (this: typeof proto) {
		await close.call(this);
		await rename(replacement, path);
	});
	await expect(gallery.exportOriginal(jobId, live())).rejects.toThrow(
		"changed during verification",
	);
	expect((await gallery.get(jobId))?.available).toBe(true);
	expect((await gallery.exportOriginal(jobId, live()))?.path).toBeString();
});

test.each([
	["export", "meta", 2],
	["export", "2", 2],
	["read", "2", 2],
	["head", "meta", 1],
] as const)(
	"positioned %s when %s is replaced after verification",
	async (mode, file, position) => {
		const token = await claim(jobId, "seedream-5.5-layerize");
		if (!token) throw new Error("Missing claim.");
		const save = galleryStorage(installation).positionedAttempt(jobId, token, 2);
		const image = { mime: "image/png", width: 1, height: 1 } as const;
		const layer = await sharp(referencePng).negate().png().toBuffer();
		await save.stage(referencePng, image, null, {});
		await save.stage(layer, image, [0, 0, 1, 1], {});
		expect(await save.publish(() => {})).toBe("saved");
		await providerStore(installation).remove("poyo");
		const name = (await galleryFiles()).find((name) => name.endsWith(`-${token}-${file}`));
		if (!name) throw new Error("Missing saved file.");
		const path = join(directory, name);
		const replacement = join(directory, "replacement");
		await copyFile(path, replacement);
		const proto = await fileHandleMethods();
		const close = proto.close;
		{
			// Metadata closes first, then the selected member. Replace the checked file
			// after hashing and immediately before the final path identity check.
			using swap = spyOn(proto, "close");
			if (file !== "meta") swap.mockImplementationOnce(close);
			swap.mockImplementationOnce(async function (this: typeof proto) {
				await close.call(this);
				await rename(replacement, path);
			});
			const read = mode === "head" ? gallery.headImage : gallery.openImage;
			await expect(
				mode === "export"
					? gallery.exportOriginal(jobId, live(), position)
					: read(jobId, live(), position),
			).rejects.toThrow("changed during verification");
		}
		expect((await gallery.get(jobId))?.available).toBe(true);
		const result = await gallery.exportOriginal(jobId, live(), position);
		if (!result) throw new Error("Missing export.");
		expect(await readFile(result.path)).toEqual(position === 1 ? referencePng : layer);
	},
);

test("a missing export destination does not invalidate the original", async () => {
	await publishImage(await claim());
	const proto = await fileHandleMethods();
	using _write = spyOn(proto, "writeFile").mockRejectedValueOnce(
		Object.assign(new Error("destination"), { code: "ENOENT" }),
	);
	await expect(gallery.exportOriginal(jobId, live())).rejects.toThrow("destination");
	expect((await gallery.get(jobId))?.available).toBe(true);
	expect((await gallery.exportOriginal(jobId, live()))?.path).toBeString();
});

test("a failed directory sync identifies the published copy without deleting its replacement", async () => {
	await publishVideo(await claim(jobId, "h3-max"));
	const proto = await fileHandleMethods();
	const sync = proto.sync;
	using _sync = spyOn(proto, "sync").mockImplementation(async function (this: typeof proto) {
		if ((await this.stat()).isDirectory()) throw new Error("directory sync");
		return sync.call(this);
	});
	const result = await gallery.exportOriginal(jobId, live());
	if (!result) throw new Error("Missing export");
	expect(result.syncUnconfirmed).toBe(true);
	_sync.mockRestore();
	expect(await readFile(result.path)).toEqual(h264Aac());
	await rename(result.path, join(directory, "moved"));
	await writeFile(result.path, "owner file");
	await gallery.recover();
	expect(await readFile(result.path, "utf8")).toBe("owner file");
});

test("a stuck temp link after publication does not block the next export", async () => {
	await publishImage(await claim());
	const root = join(directory, "exports");
	const unlink = fs.unlink;
	let stuck: Parameters<typeof unlink>[0] | undefined;
	using cleanup = spyOn(fs, "unlink").mockImplementation(async (path) => {
		stuck ??= path;
		if (path === stuck) throw new Error("temporary cleanup");
		await unlink(path);
	});
	const saved = await gallery.exportOriginal(jobId, live());
	if (!saved) throw new Error("Missing export");
	expect(await readdir(root)).toHaveLength(2);
	expect(runtimeEntry(installation).pendingDisk).toBe(0n);
	const next = await gallery.exportOriginal(jobId, live());
	if (!next) throw new Error("Missing second export");
	cleanup.mockRestore();
	await gallery.recover();
	expect((await readdir(root)).sort()).toEqual([basename(saved.path), basename(next.path)].sort());
	expect(await readFile(saved.path)).toEqual(referencePng);
});

test("export shares free space with both scratch pools in either order and active Gallery staging", async () => {
	const path = join(directory, "exports");
	const floor = 512n * 1024n * 1024n;
	await publishImage(await claim());
	const stat = disk.statfsSync(directory, { bigint: true });
	const supply = floor + BigInt(videoByteLimit + referencePng.length);
	using _space = spyOn(disk, "statfsSync").mockReturnValue({ ...stat, bsize: 1n, bavail: supply });
	const pool = createScratchPool(installation);
	await pool.reclaim();
	const av = await pool.streamed();
	const buffered = await pool.scope("image");
	for (const writer of [av, buffered]) {
		const held = writer.reserve(1);
		await expect(gallery.exportOriginal(jobId, live())).rejects.toBeInstanceOf(ScratchFull);
		held.release();
	}
	await installation.use((db) =>
		db.run(sql`INSERT INTO gallery_staging(job_id,attempt,bytes) VALUES (${jobId},'occupied',1)`),
	);
	await expect(gallery.exportOriginal(jobId, live())).rejects.toBeInstanceOf(ScratchFull);
	await installation.use((db) => db.run(sql`DELETE FROM gallery_staging`));
	expect(await readdir(path)).toEqual([]);
	const openFile = fs.open;
	let attempts = 0;
	using _open = spyOn(fs, "open").mockImplementation(async (name, ...args) => {
		if (String(name).endsWith(".part") && args[0] === "wx") {
			expect(() => av.reserve(1)).toThrow(ScratchFull);
			expect(() => buffered.reserve(1)).toThrow(ScratchFull);
			if (++attempts === 1) throw new Error("open failed");
		}
		return openFile(name, ...args);
	});
	await expect(gallery.exportOriginal(jobId, live())).rejects.toThrow("open failed");
	expect((await gallery.exportOriginal(jobId, live()))?.path).toBeString();
	expect(attempts).toBe(2);
	av.reserve(1).release();
	buffered.reserve(1).release();
});

function requestExport() {
	const origin = new URL("http://127.0.0.1:7777");
	const url = new URL(`/gallery/${jobId}/export`, origin);
	return exportOriginal({
		locals: { studio: { gallery, origin } },
		params: { jobId },
		url,
		request: new Request(url, { method: "POST", headers: { origin: origin.origin } }),
	} as Parameters<typeof exportOriginal>[0]);
}

test("a refused hard link publishes nothing and leaves the original exportable", async () => {
	await publishImage(await claim());
	using _link = spyOn(fs, "link").mockRejectedValueOnce(
		Object.assign(new Error("unsupported"), { code: "EOPNOTSUPP" }),
	);
	expect((await requestExport()).status).toBe(501);
	expect(await readdir(join(directory, "exports"))).toEqual([]);
	expect(runtimeEntry(installation).pendingDisk).toBe(0n);
	expect((await requestExport()).status).toBe(200);
});

test("a failed export cleanup preserves the disk error and holds only the partial until retry", async () => {
	await publishImage(await claim());
	const stat = disk.statfsSync(directory, { bigint: true });
	const supply = 512n * 1024n * 1024n + BigInt(videoByteLimit + referencePng.length);
	using _space = spyOn(disk, "statfsSync").mockReturnValue({ ...stat, bsize: 1n, bavail: supply });
	const pool = createScratchPool(installation);
	await pool.reclaim();
	const buffered = await pool.scope("image");
	const folder = join(directory, "exports");
	{
		const probe = await open(directory, "r");
		const proto = Object.getPrototypeOf(probe) as typeof probe;
		await probe.close();
		const close = proto.close;
		let failed: typeof proto | undefined;
		using _write = spyOn(proto, "writeFile").mockImplementation(async function (
			this: typeof proto,
		) {
			failed = this;
			throw Object.assign(new Error("write failed"), { code: "ENOSPC" });
		});
		using _close = spyOn(proto, "close").mockImplementation(async function (this: typeof proto) {
			await close.call(this);
			if (this === failed) throw Object.assign(new Error("close failed"), { code: "EIO" });
		});
		using _remove = spyOn(fs, "unlink").mockRejectedValue(new Error("busy"));
		const response = await requestExport();
		expect(response.status).toBe(507);
	}
	expect(await readdir(folder)).toEqual([expect.stringMatching(/\.part$/)]);
	expect(runtimeEntry(installation).pendingDisk).toBe(BigInt(referencePng.length));
	buffered.reserve(1).release();
	const output = await gallery.exportOriginal(jobId, live());
	if (!output) throw new Error("Missing export.");
	expect(await readdir(folder)).toEqual([basename(output.path)]);
	expect(runtimeEntry(installation).pendingDisk).toBe(0n);
});

test("export writes bounded chunks and checks the actual private copy before publication", async () => {
	const source = await sharp({
		create: { width: 256, height: 256, channels: 4, background: "#456789" },
	})
		.png({ compressionLevel: 0 })
		.toBuffer();
	await galleryStorage(installation).publish(
		jobId,
		(await claim()) ?? "",
		source,
		await verifyImage(source),
	);
	const proto = await fileHandleMethods();
	const original = proto.writeFile;
	let writes = 0;
	let corrupt = true;
	using _write = spyOn(proto, "writeFile").mockImplementation(async function (
		this: typeof proto,
		chunk,
	) {
		if (!Buffer.isBuffer(chunk)) throw new Error("Expected an export chunk.");
		expect(chunk.byteLength).toBeLessThanOrEqual(65536);
		writes++;
		await original.call(this, corrupt ? Buffer.alloc(chunk.byteLength) : chunk);
	});
	await expect(gallery.exportOriginal(jobId, live())).rejects.toThrow("integrity");
	expect(await readdir(join(directory, "exports"))).toEqual([]);
	expect(writes).toBeGreaterThan(1);
	corrupt = false;
	const output = await gallery.exportOriginal(jobId, live());
	if (!output) throw new Error("Missing export.");
	expect(await readFile(output.path)).toEqual(source);
});

test("shutdown drains the export before reopening the installation", async () => {
	await publishImage(await claim());
	const proto = await fileHandleMethods();
	const original = proto.writeFile;
	const writing = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	using _write = spyOn(proto, "writeFile").mockImplementation(async function (
		this: typeof proto,
		...args
	) {
		await original.apply(this, args);
		writing.resolve();
		await finish.promise;
	});
	const pending = gallery.exportOriginal(jobId, live());
	await writing.promise;
	const closing = installation.close();
	const stopped = pending.then(
		() => false,
		() => true,
	);
	finish.resolve();
	await closing;
	expect(await stopped).toBe(true);
	expect(await readdir(join(directory, "exports"))).toEqual([]);
});

test("export counts legacy images and video alongside physical capture and both upload pools", async () => {
	await publishImage(await claim());
	const entry = runtimeEntry(installation);
	const capture = await claim("capture");
	const legacy = await claim("legacy");
	if (!capture || !legacy) throw new Error("Missing claims");
	entry.captureWriters.add(capture);
	const allowance = standardProfile.bytes;
	await installation.use((db) =>
		db.run(sql`INSERT INTO gallery_staging(job_id,attempt,bytes)
		VALUES ('legacy',${legacy},${allowance}),('capture',${capture},${allowance}),(${jobId},NULL,20)`),
	);
	const pool = createScratchPool(installation);
	await pool.reclaim();
	const av = (await pool.streamed()).reserve(2);
	const buffered = (await pool.scope("image")).reserve(3);
	using known = reserveDisk(installation, directory, 7);
	using unknown = reserveDisk(installation, directory, 20, { initial: 0 });
	unknown.grow(5);
	const exact = {
		...disk.statfsSync(directory, { bigint: true }),
		bsize: 1n,
		bavail: freeSpaceFloor + BigInt(videoByteLimit + allowance + referencePng.length + 17),
	};
	using space = spyOn(disk, "statfsSync").mockReturnValue({ ...exact, bavail: exact.bavail - 1n });
	try {
		expect((await requestExport()).status).toBe(507);
		expect(await readdir(join(directory, "exports"))).toEqual([]);
		expect(entry.pendingDisk).toBe(17n);
		space.mockReturnValue(exact);
		const openFile = fs.open;
		using _open = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
			if (String(path).endsWith(".part") && args[0] === "wx") {
				expect(entry.pendingDisk).toBe(exact.bavail - freeSpaceFloor);
				expect(() => unknown.grow(6)).toThrow(ScratchFull);
				space.mockReturnValue({ ...exact, bavail: exact.bavail - 3n });
				unknown.written(3);
				expect(() => unknown.grow(6)).toThrow(ScratchFull);
				buffered.release();
				unknown.grow(8);
			}
			return openFile(path, ...args);
		});
		expect((await requestExport()).status).toBe(200);
		expect(entry.pendingDisk).toBe(14n);
	} finally {
		av.release();
		buffered.release();
		known.release();
		unknown.release();
	}
	expect(entry.pendingDisk).toBe(0n);
});

test("a late pair marker withdraws ordinary reads and fences the export already in flight", async () => {
	await publishImage(await claim());
	const storage = galleryStorage(installation);
	const source = await storage.exportSource(jobId, live());
	if (!source) throw new Error("Missing export");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_outcome='{"pairRemoval":null}' WHERE id=${jobId}`),
	);
	expect(
		await source.publish(await fs.stat(source.path, { bigint: true }), async () => "unexpected"),
	).toBeNull();
	await source.unavailable();
	expect(await gallery.list()).toEqual([]);
	expect(await gallery.get(jobId)).toBeNull();
	expect(await gallery.thumbnail(jobId, live())).toBeNull();
	expect(await gallery.headImage(jobId)).toBeNull();
	expect(await storage.read(jobId)).toBeNull();
	await gallery.recover();
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_outcome=NULL WHERE id=${jobId}`),
	);
	expect((await storage.read(jobId))?.bytes).toEqual(referencePng);
});

test("a surviving member without its job blocks ordinary playback, posters and removal", async () => {
	await publishVideo(await claim(jobId, "h3-max"));
	const revision = (await gallery.get(jobId))?.revision;
	if (!revision) throw Error("Missing revision");
	const storage = galleryStorage(installation);
	expect(await storage.savePoster(jobId, revision, referencePng, live())).toBeTrue();
	await installation.use(async (db) => {
		await db.run(
			sql`UPDATE image_job SET binding=${`original-shared-pair-v1:${"a".repeat(64)}`},task_id='task' WHERE id=${jobId}`,
		);
		await db.run(
			sql`INSERT INTO gallery_pair_member(job_id,position,generation,due) VALUES (${jobId},2,1,0)`,
		);
		await db.run(sql`DELETE FROM image_job WHERE id=${jobId}`);
	});
	expect(await gallery.remove(jobId)).toBeFalse();
	expect(await gallery.poster(jobId)).toBeNull();
	expect(await gallery.openVideo(jobId)).toBeNull();
	expect(await gallery.list()).toEqual([]);
	await gallery.recover();
	await installation.use((db) =>
		db.run(sql`DELETE FROM gallery_pair_member WHERE job_id=${jobId}`),
	);
	expect(await gallery.poster(jobId)).toEqual(referencePng);
});

test("recovery preserves disputed deletions and unavailable files even with only paired staging left", async () => {
	const other = crypto.randomUUID();
	await publishImage(await claim());
	await publishImage(await claim(other), other);
	for (const id of [jobId, other])
		await installation.use(async (db) => {
			await db.run(
				sql`UPDATE gallery_image SET state=${id === other ? "unavailable" : "deleting"} WHERE job_id=${id}`,
			);
			await db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${id},2)`);
			await db.run(sql`DELETE FROM image_job WHERE id=${id}`);
		});
	await gallery.recover();
	expect(await gallery.list()).toEqual([]);
	for (const id of [jobId, other]) {
		expect(await readFile(join(directory, `gallery-${digest(id)}`))).toEqual(referencePng);
		expect(
			await installation.use((db) =>
				db.get(sql`SELECT state FROM gallery_image WHERE job_id=${id}`),
			),
		).toEqual({ state: id === other ? "unavailable" : "deleting" });
	}
});
