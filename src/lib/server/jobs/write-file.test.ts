import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDisk, DiskFull, freeSpaceFloor } from "../disk";
import { writeFile } from "./write-file";

const folder = await mkdtemp(join(tmpdir(), "siluet-write-"));
afterAll(() => rm(folder, { recursive: true, force: true }));

const mb = 1024 * 1024;
const signal = new AbortController().signal;
const stream = (...parts: string[]) =>
	new Response(parts.join("")).body as ReadableStream<Uint8Array>;
const disk = createDisk(folder, () => freeSpaceFloor + 64 * mb);
const write = (source: ReadableStream<Uint8Array>, more = {}) =>
	writeFile(source, join(folder, "file"), { limit: 100, size: null, disk, signal, ...more });

test("a whole file is written and described by its bytes", async () => {
	const { size, sha256, head } = await write(stream("hello ", "world"), { size: 11 });
	expect({ size, head: head.toString() }).toEqual({ size: 11, head: "hello world" });
	expect(sha256).toBe(new Bun.CryptoHasher("sha256").update("hello world").digest("hex"));
	expect(await Bun.file(join(folder, "file")).text()).toBe("hello world");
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

test("space is set aside before writing and given back afterwards", async () => {
	await expect(write(stream("x"), { limit: 100 * mb, size: 65 * mb })).rejects.toThrow(DiskFull);
	expect(await readdir(folder)).toEqual([]);
	// Everything the attempts above set aside is free again.
	disk.reserve(64 * mb).release();
});
