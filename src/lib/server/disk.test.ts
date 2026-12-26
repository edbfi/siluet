import { expect, test } from "bun:test";
import { createDisk, DiskFull, freeSpaceFloor } from "./disk";

test("files written at the same time cannot promise the same space", () => {
	let free = freeSpaceFloor + 100;
	const disk = createDisk("/", () => free);
	const first = disk.reserve(60);
	expect(() => disk.reserve(41)).toThrow(DiskFull);
	first.written(50);
	free -= 50;
	expect(() => disk.reserve(41)).toThrow(DiskFull);
	const second = disk.reserve(40);
	first.release();
	first.release();
	expect(() => disk.reserve(11)).toThrow(DiskFull);
	second.release();
	disk.reserve(50).release();
});

test("the real disk is read", () => {
	expect(() => createDisk("/").reserve(Number.MAX_SAFE_INTEGER)).toThrow("free disk space");
});
