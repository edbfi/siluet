import { afterAll, expect, test } from "bun:test";
import { mkdtemp, open, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encryptedSize, openEncrypted } from "../crypto/stream";
import { createDisk, DiskFull, freeSpaceFloor } from "./disk";
import { openFolder } from "./encrypted-folder";
import { writeFile } from "./write-file";

const folder = await mkdtemp(join(tmpdir(), "siluet-write-"));
afterAll(() => rm(folder, { recursive: true, force: true }));

const mb = 1024 * 1024;
const signal = new AbortController().signal;
const stream = (...parts: string[]) =>
	new Response(parts.join("")).body as ReadableStream<Uint8Array>;
const disk = createDisk(folder, () => freeSpaceFloor + 64 * mb);
const seal = { key: Buffer.alloc(32, 7), associated: Buffer.from("this file") };
const write = (source: ReadableStream<Uint8Array>, more = {}) =>
	writeFile(source, join(folder, "file"), { limit: 100, size: null, disk, seal, signal, ...more });

test("a whole file is encrypted, and described by its own bytes", async () => {
	const { size, sha256, head } = await write(stream("hello ", "world"), { size: 11 });
	expect({ size, head: head.toString() }).toEqual({ size: 11, head: "hello world" });
	expect(sha256).toBe(new Bun.CryptoHasher("sha256").update("hello world").digest("hex"));
	expect(await Bun.file(join(folder, "file")).text()).not.toContain("hello");
	const handle = await open(join(folder, "file"));
	const file = await openEncrypted(handle, seal.key, seal.associated, 11);
	expect((await file.bytes(11)).toString()).toBe("hello world");
	await file.close();
	await rm(join(folder, "file"));
});

test("a file that is short, long, empty or stopped leaves nothing behind", async () => {
	const stop = new AbortController();
	const endless = new ReadableStream<Uint8Array>({
		start: (controller) => controller.enqueue(new Uint8Array(5)),
	});
	const stopped = write(endless, { signal: stop.signal });
	setTimeout(() => stop.abort(new Error("Stopped.")), 5);
	await expect(stopped).rejects.toThrow("Stopped.");
	await expect(write(stream("abc"), { size: 4 })).rejects.toMatchObject({ reason: "incomplete" });
	await expect(write(stream("abcde"), { size: 4 })).rejects.toMatchObject({ reason: "incomplete" });
	await expect(write(stream(""))).rejects.toMatchObject({ reason: "empty" });
	for (const size of [null, 101])
		await expect(write(stream("x".repeat(101)), { size })).rejects.toMatchObject({
			reason: "too-large",
		});
	expect(await readdir(folder)).toEqual([]);
});

test("after a stop nothing more is written or put in place, although its bytes are ready", async () => {
	const stop = new AbortController();
	let pulls = 0;
	const ready = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (++pulls === 3) stop.abort(new Error("Stopped."));
			controller.enqueue(new Uint8Array(10));
		},
	});
	await expect(write(ready, { limit: 10_000, signal: stop.signal })).rejects.toThrow("Stopped.");
	expect(pulls).toBeLessThan(6);

	const storage = { id: "studio", directory: folder, fileKey: seal.key };
	const previews = await openFolder(storage, disk, "previews");
	const late = new AbortController();
	{
		const options = { limit: 10, size: 1, signal: late.signal };
		await using file = await previews.write("one", new Uint8Array(1), options);
		late.abort(new Error("Stopped."));
		await expect(file.place()).rejects.toThrow("Stopped.");
	}
	expect(await readdir(join(folder, "previews"))).toEqual([]);
	await rm(join(folder, "previews"), { recursive: true });
});

test("space is set aside before writing and given back afterwards", async () => {
	// What it takes on the disk counts, which is more than the file itself.
	const large = { limit: 100 * mb, size: 64 * mb };
	expect(encryptedSize(large.size)).toBeGreaterThan(large.size);
	await expect(write(stream("x"), large)).rejects.toThrow(DiskFull);
	expect(await readdir(folder)).toEqual([]);
	// Everything the attempts above set aside is free again.
	disk.reserve(64 * mb).release();
});
