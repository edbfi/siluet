import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { reserveDisk, ScratchFull } from "./disk-space";

test("unknown bodies grow under a finite cap and compete with fixed claims only for unwritten bytes", async () => {
	const root = await createOwnerDirectory();
	const db = await openRuntimeInstallation(root);
	try {
		const floor = 512n * 1024n * 1024n;
		let available = floor + 10n;
		const claim = (limit: number, initial = limit) =>
			reserveDisk(db, root, limit, { initial, readFreeBytes: () => available });
		expect(() =>
			reserveDisk(db, root, 10, {
				readFreeBytes: () => {
					throw new Error("unreadable");
				},
			}),
		).toThrow("unreadable");
		const unknown = claim(12, 0);
		unknown.grow(5);
		available -= 3n;
		unknown.written(3);
		// Five bytes remain free. A failed growth must not mutate the claim.
		expect(() => unknown.grow(11)).toThrow(ScratchFull);
		const fixed = claim(5);
		expect(() => unknown.grow(6)).toThrow(ScratchFull);
		fixed.release();
		fixed.release();
		available -= 1n;
		expect(() => unknown.grow(10)).toThrow(ScratchFull);
		unknown.grow(9);
		expect(() => unknown.written(7)).toThrow(RangeError);
		expect(() => unknown.grow(8)).toThrow(RangeError);
		available += 20n;
		expect(() => unknown.grow(13)).toThrow(RangeError);
		unknown.grow(12);
		unknown.written(9);
		unknown.release();
		expect(() => unknown.grow(12)).toThrow();
		expect(() => claim(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
		expect(() => claim(1, -1)).toThrow(RangeError);
	} finally {
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
});
