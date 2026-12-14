import { expect, test } from "bun:test";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { openInstallation } from "../../db/installation";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { createScratchPool, ScratchFull, scratchRemovals } from "./scratch";

test("upper-bound reserve, smaller commit", async () => {
	const root = await createOwnerDirectory();
	const installation = await openRuntimeInstallation(root);
	try {
		const pool = createScratchPool(installation, { bytes: 10 });
		await pool.reclaim();
		const image = await pool.scope("image");
		const video = await pool.scope("video");
		expect(image.directory).toBe(join(installation.directory, "scratch", "image"));
		const pending = video.reserve(8);
		expect(() => image.reserve(3)).toThrow("Local scratch full");
		pending.commit(5);
		expect(pool.used).toBe(5);
		const second = image.reserve(5);
		expect(() => pending.commit(6)).toThrow(RangeError);
		second.release();
		second.release();
		pending.release();
		expect(pool.used).toBe(0);
		expect(() => image.reserve(0)).toThrow(RangeError);
		expect(() => image.reserve(11)).toThrow("Local scratch full");
	} finally {
		await installation.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("reclaim needs the lock handle; a contending runtime fails first", async () => {
	const root = await createOwnerDirectory();
	const plain = await openInstallation(root);
	await plain.close();
	await expect(createScratchPool(plain as RuntimeInstallation).reclaim()).rejects.toThrow(
		"runtime installation lock",
	);
	const installation = await openRuntimeInstallation(root);
	try {
		const leftover = join(installation.directory, "scratch", "image");
		await mkdir(leftover, { recursive: true });
		await writeFile(join(leftover, crypto.randomUUID()), "interrupted copy");
		const pool = createScratchPool(installation);
		await expect(pool.scope("image")).rejects.toThrow("Reclaim");
		await pool.reclaim();
		expect(await readdir(join(installation.directory, "scratch"))).toEqual([]);
		const active = await pool.scope("image");
		await writeFile(join(active.directory, "active"), "in use");
		// A second runtime is refused before it can reach reclaim.
		await expect(openRuntimeInstallation(root)).rejects.toThrow("in use");
		const entry = new URL("../../db/runtime-installation.ts", import.meta.url).href;
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				`import {openRuntimeInstallation} from ${JSON.stringify(entry)}; try { await openRuntimeInstallation(process.argv[1]); process.exit(2) } catch (error) { process.exit(error.message === "Studio installation is in use." ? 0 : 3) }`,
				root,
			],
			{ stdout: "ignore", stderr: "ignore" },
		);
		expect(await child.exited).toBe(0);
		expect(await readdir(active.directory)).toEqual(["active"]);
	} finally {
		await installation.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("reclaim retries a busy leftover with backoff and names scratch when it gives up", async () => {
	const root = await createOwnerDirectory();
	const installation = await openRuntimeInstallation(root);
	try {
		const busy = () => Object.assign(new Error("resource busy"), { code: "EBUSY" });
		let attempts = 0;
		const retrying = createScratchPool(installation, {
			retryDelays: [1, 1, 1],
			removeTree: async (path) => {
				if (++attempts < 3) throw busy();
				await rm(path, { recursive: true, force: true });
			},
		});
		await retrying.reclaim();
		expect(attempts).toBe(3);
		attempts = 0;
		const stuck = createScratchPool(installation, {
			retryDelays: [1, 1, 1],
			removeTree: async () => {
				attempts++;
				throw busy();
			},
		});
		await expect(stuck.reclaim()).rejects.toThrow(
			"Unable to clear Siluet's scratch directory from an earlier run",
		);
		expect(attempts).toBe(4);
	} finally {
		await installation.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("buffered scratch after A/V cannot spend its pending space, even after failed cleanup", async () => {
	const root = await createOwnerDirectory();
	const db = await openRuntimeInstallation(root);
	try {
		let available = 512n * 1024n * 1024n + 10n;
		const pool = createScratchPool(db, {
			bytes: 20,
			streamedBytes: 20,
			readFreeBytes: () => available,
		});
		await pool.reclaim();
		const image = await pool.scope("image");
		const av = await pool.streamed();
		const first = av.reserve(7);
		expect(() => image.reserve(4)).toThrow(ScratchFull);
		const second = image.reserve(3);
		expect(pool.used).toBe(10);
		let busy = true;
		const removal = scratchRemovals(async () => {
			if (busy) throw new Error("busy");
		}, []);
		await removal.unlink("pending", first);
		expect(() => image.reserve(1)).toThrow(ScratchFull);
		busy = false;
		await removal.sweep();
		expect(pool.used).toBe(3);
		available -= 2n;
		second.commit(2);
		expect(pool.used).toBe(2);
		const exact = image.reserve(8);
		expect(() => av.reserve(1)).toThrow(ScratchFull);
		second.release();
		exact.release();
		expect(pool.used).toBe(0);
	} finally {
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
});
