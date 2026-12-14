import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { open, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { openRuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { galleryStorage } from "../gallery/storage";
import { verifyImage } from "../gallery/verify-image";
import { acquirePreparation } from "../media-cleanup/preparation";
import { createSourceReceiver } from "./receive-source";
import { createScratchPool, ScratchFull } from "./scratch";

const freeFloor = 512n * 1024n * 1024n;

async function withScratch(
	work: (
		installation: Awaited<ReturnType<typeof openRuntimeInstallation>>,
		pool: ReturnType<typeof createScratchPool>,
	) => Promise<void>,
	options: Parameters<typeof createScratchPool>[1] = {},
) {
	const root = await createOwnerDirectory();
	const installation = await openRuntimeInstallation(root);
	try {
		const pool = createScratchPool(installation, options);
		await pool.reclaim();
		await work(installation, pool);
	} finally {
		await installation.close();
		await rm(root, { recursive: true, force: true });
	}
}

function attachment(length: string | null, chunks: number[][], close = true) {
	const headers = new Headers();
	if (length !== null) headers.set("Content-Length", length);
	const cancelled = Promise.withResolvers<void>();
	const waiting = Promise.withResolvers<void>();
	const controller = new AbortController();
	let pulls = 0;
	const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
		{
			pull(stream) {
				const chunk = chunks[pulls++];
				if (chunk) stream.enqueue(Uint8Array.from(chunk));
				else if (close) stream.close();
				else {
					waiting.resolve();
					return new Promise(() => {});
				}
			},
			cancel() {
				cancelled.resolve();
			},
		},
		{ highWaterMark: 0 },
	);
	return {
		body,
		headers,
		signal: controller.signal,
		abort: () => controller.abort(),
		cancelled: cancelled.promise,
		waiting: waiting.promise,
		get pulls() {
			return pulls;
		},
	};
}

test("receives successive byte chunks into one private source with its size and digest", async () => {
	await withScratch(async (installation, pool) => {
		const receive = await createSourceReceiver(installation, pool);
		const directory = join(installation.directory, "scratch", "source");
		const request = attachment("4", [[1, 2], [], [3, 4]]);
		const result = await receive(request, 4, async ({ path, file, size, digest }) => {
			const [name] = await readdir(directory);
			expect(name).toMatch(/^[a-f0-9-]{36}$/);
			expect(path).toBe(join(directory, name));
			expect((await stat(directory)).mode & 0o777).toBe(0o700);
			expect((await stat(path)).mode & 0o777).toBe(0o600);
			expect(await readFile(path)).toEqual(Buffer.from([1, 2, 3, 4]));
			expect((await file.stat()).size).toBe(size);
			expect(size).toBe(4);
			expect(digest).toBe(
				createHash("sha256")
					.update(Buffer.from([1, 2, 3, 4]))
					.digest("hex"),
			);
			return "prepared";
		});
		expect(result).toBe("prepared");
		expect(request.body.locked).toBeFalse();
		expect(await readdir(directory)).toEqual([]);
		expect(pool.used).toBe(0);
	});
});

test("keeps the installation permit through the wait for preparation and releases it at handoff", async () => {
	await withScratch(async (installation, pool) => {
		const receive = await createSourceReceiver(installation, pool);
		const anotherRoute = await createSourceReceiver(installation, pool);
		const imagePreparation = acquirePreparation(installation);
		const imageSettled = runtimeEntry(installation).preparation?.settled;
		const allowHandoff = Promise.withResolvers<void>();
		const received = Promise.withResolvers<void>();
		const handedOff = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const dir = join(installation.directory, "scratch", "source");
		const first = attachment("1", [[1]]);
		const pending = receive(first, 1, async (_, releasePermit) => {
			received.resolve();
			await allowHandoff.promise;
			using _preparation = acquirePreparation(installation);
			releasePermit();
			handedOff.resolve();
			await finish.promise;
			// A repeated release must not return a permit somebody else acquired.
			releasePermit();
		});
		try {
			await received.promise;
			const busy = attachment("1", [[2]]);
			await expect(anotherRoute(busy, 1, async () => {})).rejects.toMatchObject({
				code: "busy",
			});
			expect(busy.pulls).toBe(0);
			await busy.cancelled;
			imagePreparation.release();
			await imageSettled;
			allowHandoff.resolve();
			await handedOff.promise;
			expect(pool.used).toBe(1);
			await anotherRoute(attachment("1", [[3]]), 1, async () => {
				expect((await readdir(dir)).length).toBe(2);
				finish.resolve();
				await pending;
				const stillBusy = attachment("1", [[4]]);
				await expect(receive(stillBusy, 1, async () => {})).rejects.toMatchObject({
					code: "busy",
				});
				expect(stillBusy.pulls).toBe(0);
			});
		} finally {
			imagePreparation.release();
			await imageSettled;
			allowHandoff.resolve();
			finish.resolve();
			await pending;
		}
		expect(await readdir(dir)).toEqual([]);
		expect(pool.used).toBe(0);
	});
});

test("shares the A/V budget between sources and copies and preserves the volume free floor", async () => {
	let available = freeFloor + 14n;
	await withScratch(
		async (installation, pool) => {
			const image = await pool.scope("image");
			const av = await pool.streamed();
			const receive = await createSourceReceiver(installation, pool);
			const copyHold = av.reserve(6);
			const imageHold = image.reserve(8);
			try {
				available = freeFloor + 9n;
				for (const size of [5, 4]) {
					const refused = attachment(String(size), [[1]]);
					await expect(receive(refused, 10, async () => {})).rejects.toBeInstanceOf(ScratchFull);
					expect(refused.pulls).toBe(0);
					await refused.cancelled;
				}
				expect(await readdir(av.sourceDirectory)).toEqual([]);
				available = freeFloor + 10n;
				await expect(
					receive(attachment("4", [[1, 2, 3, 4]]), 4, async () => {}),
				).rejects.toBeInstanceOf(ScratchFull);
				imageHold.commit(8);
				await receive(attachment("4", [[1, 2, 3, 4]]), 4, async () => {
					expect(pool.used).toBe(18);
					expect(() => av.reserve(1)).toThrow(ScratchFull);
					expect(() => image.reserve(1)).toThrow(ScratchFull);
				});
			} finally {
				copyHold.release();
				imageHold.release();
			}
			expect(pool.used).toBe(0);
		},
		{ bytes: 8, streamedBytes: 10, readFreeBytes: () => available },
	);
});

test("rejects invalid declarations before reading and removes short or overlong writes", async () => {
	await withScratch(async (installation, pool) => {
		const receive = await createSourceReceiver(installation, pool);
		const onReceived = () => Promise.reject(new Error("A refused source reached preparation."));
		for (const length of [null, "", "0", "1.5", "1e2", "1, 2", "-1", "5"]) {
			const request = attachment(length, [[1]]);
			await expect(receive(request, 4, onReceived)).rejects.toMatchObject({
				code: length === "5" ? "attached-size" : "attachment-length",
			});
			expect(request.pulls).toBe(0);
			await request.cancelled;
		}
		for (const chunks of [[[1]], [[1, 2], [3]]]) {
			const request = attachment("2", chunks);
			await expect(receive(request, 4, onReceived)).rejects.toMatchObject({
				code: "attachment-length",
			});
			expect(request.body.locked).toBeFalse();
			expect(await readdir(join(installation.directory, "scratch", "source"))).toEqual([]);
			expect(pool.used).toBe(0);
		}
		await receive(attachment("1", [[1]]), 4, async () => {});
	});
});

test("removes a partial source on abort and reclaims the permit and reservation", async () => {
	await withScratch(async (installation, pool) => {
		const receive = await createSourceReceiver(installation, pool);
		const first = attachment("4", [[1, 2]], false);
		const source = join(installation.directory, "scratch", "source");
		const pending = receive(first, 4, async () => {
			throw new Error("An aborted source reached preparation.");
		});
		await first.waiting;
		const [name] = await readdir(source);
		expect((await stat(join(source, name))).size).toBe(2);
		first.abort();
		await expect(pending).rejects.toMatchObject({ code: "cancelled" });
		await first.cancelled;
		expect(first.body.locked).toBeFalse();
		expect(await readdir(source)).toEqual([]);
		expect(pool.used).toBe(0);
		await receive(attachment("1", [[1]]), 4, async () => {});
	});
});

test("keeps the installation locked until a handed-off source is cleaned up", async () => {
	await withScratch(async (installation, pool) => {
		const receive = await createSourceReceiver(installation, pool);
		const handedOff = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const pending = receive(attachment("1", [[1]]), 1, async ({ path }, releasePermit) => {
			releasePermit();
			handedOff.resolve();
			await finish.promise;
			expect(await readFile(path)).toEqual(Buffer.from([1]));
		});
		await handedOff.promise;
		const closing = installation.close();
		try {
			const reopen = openRuntimeInstallation(installation.directory).then(async (other) => {
				await other.close();
			});
			await expect(reopen).rejects.toThrow("in use");
			const later = attachment("1", [[2]]);
			await expect(receive(later, 1, async () => {})).rejects.toMatchObject({
				code: "cancelled",
			});
			expect(later.pulls).toBe(0);
		} finally {
			finish.resolve();
			await pending;
			await closing;
		}
		expect(pool.used).toBe(0);
	});
});

test("times out without EOF and still gives up on a trickle at the whole-receive deadline", async () => {
	await withScratch(async (installation, pool) => {
		const receive = await createSourceReceiver(installation, pool, { idleMs: 35 });
		const stalled = attachment("2", [[1, 2]], false);
		const fail = () => Promise.reject(new Error("A late source reached preparation."));
		await expect(receive(stalled, 4, fail)).rejects.toMatchObject({ code: "timeout" });
		await stalled.cancelled;
		expect(pool.used).toBe(0);
		expect(await readdir(join(installation.directory, "scratch", "source"))).toEqual([]);

		let now = 0;
		const bounded = await createSourceReceiver(installation, pool, {
			idleMs: 3_000,
			receiveMs: 5_500,
			monotonic: () => now,
		});
		const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
			{
				pull(controller) {
					now += 2_000;
					controller.enqueue(Uint8Array.of(1));
				},
			},
			{ highWaterMark: 0 },
		);
		await expect(bounded({ ...attachment("4", []), body }, 4, fail)).rejects.toMatchObject({
			code: "timeout",
		});
		expect(now).toBe(6_000);
		expect(pool.used).toBe(0);
		expect(await readdir(join(installation.directory, "scratch", "source"))).toEqual([]);
	});
});

test("rolls back an ENOSPC partial source while a D9 Save owns scratch on the same volume", async () => {
	await withScratch(async (installation, pool) => {
		const bytes = await sharp({
			create: { width: 4, height: 4, channels: 3, background: "blue" },
		})
			.png()
			.toBuffer();
		const save = galleryStorage(installation).imageSetAttempt(
			crypto.randomUUID(),
			crypto.randomUUID(),
			orderedSetSave(3, ["image/png"], "8k"),
		);
		try {
			const member = await save.stage(1, bytes, await verifyImage(bytes));
			const { sourceDirectory } = await pool.streamed();
			expect((await stat(sourceDirectory)).dev).toBe((await stat(member.staged)).dev);
			let failWrite = true;
			const receive = await createSourceReceiver(installation, pool, {
				async openSource(path) {
					const file = await open(path, "wx+", 0o600);
					return {
						read: file.read.bind(file),
						stat: file.stat.bind(file),
						close: file.close.bind(file),
						async write(bytes: Uint8Array, offset: number, length: number, position: number) {
							if (failWrite && position > 0) {
								expect((await file.stat()).size).toBe(1);
								throw Object.assign(new Error("Fixture volume full."), { code: "ENOSPC" });
							}
							return file.write(bytes, offset, Math.min(1, length), position);
						},
					};
				},
			});
			const request = attachment("2", [[1, 2]]);
			await expect(receive(request, 2, async () => {})).rejects.toBeInstanceOf(ScratchFull);
			await request.cancelled;
			expect(pool.used).toBe(0);
			expect(await readdir(sourceDirectory)).toEqual([]);
			expect(await readFile(member.staged)).toEqual(bytes);
			failWrite = false;
			await receive(attachment("2", [[1, 2]]), 2, async ({ path }) => {
				expect(await readFile(path)).toEqual(Buffer.from([1, 2]));
			});
		} finally {
			await save.cleanup();
		}
	});
});

test("boot reclaim removes the source and copies left when a receive process is killed", async () => {
	const root = await createOwnerDirectory();
	const scratch = join(root, "scratch");
	const childSource = `
		import { writeFile } from "node:fs/promises";
		import { join } from "node:path";
		import { openRuntimeInstallation } from ${JSON.stringify(new URL("../../db/runtime-installation.ts", import.meta.url).href)};
		import { createScratchPool } from ${JSON.stringify(new URL("./scratch.ts", import.meta.url).href)};
		import { createSourceReceiver } from ${JSON.stringify(new URL("./receive-source.ts", import.meta.url).href)};
		const installation = await openRuntimeInstallation(process.argv[1]);
		const pool = createScratchPool(installation);
		await pool.reclaim();
		for (const { directory } of [await pool.scope("image"), await pool.streamed()]) {
			await writeFile(join(directory, crypto.randomUUID()), "interrupted copy", { mode: 0o600 });
		}
		const receive = await createSourceReceiver(installation, pool);
		let started = false;
		const body = new ReadableStream({
			pull(controller) {
				if (started) {
					console.log("partial source written");
					return new Promise(() => {});
				}
				started = true;
				controller.enqueue(Uint8Array.of(1));
			},
		}, { highWaterMark: 0 });
		await receive({
			body,
			headers: new Headers({ "content-length": "2" }),
			signal: new AbortController().signal,
		}, 2, async () => { throw new Error("Partial source reached preparation."); });
	`;
	const child = Bun.spawn([process.execPath, "-e", childSource, root], {
		stdout: "pipe",
		stderr: "inherit",
	});
	try {
		const output = child.stdout.getReader();
		const { value } = await output.read();
		output.releaseLock();
		expect(new TextDecoder().decode(value)).toContain("partial source written");
		child.kill("SIGKILL");
		await child.exited;
		const source = join(scratch, "source");
		const [partial] = await readdir(source);
		expect((await stat(join(source, partial))).size).toBe(1);
		const installation = await openRuntimeInstallation(root);
		try {
			const pool = createScratchPool(installation);
			await expect(pool.streamed()).rejects.toThrow("Reclaim scratch before use.");
			await pool.reclaim();
			expect(await readdir(scratch)).toEqual([]);
			const receive = await createSourceReceiver(installation, pool);
			await receive(attachment("1", [[1]]), 1, async () => {});
		} finally {
			await installation.close();
		}
	} finally {
		child.kill("SIGKILL");
		await child.exited;
		await rm(root, { recursive: true, force: true });
	}
});

test("failed source removal preserves the refusal and the next receive sweeps the charged file", async () => {
	await withScratch(
		async (installation, pool) => {
			let blocked = true;
			const receive = await createSourceReceiver(installation, pool, {
				retryDelays: [],
				async removeFile(path) {
					if (blocked) throw Object.assign(new Error("Fixture unlink failure."), { code: "EIO" });
					await rm(path);
				},
			});
			const directory = (await pool.streamed()).sourceDirectory;
			await expect(receive(attachment("2", [[1]]), 2, async () => {})).rejects.toMatchObject({
				code: "attachment-length",
			});
			expect(pool.used).toBe(2);
			expect(await readdir(directory)).toHaveLength(1);
			blocked = false;
			await expect(receive(attachment("2", [[1, 2]]), 2, async () => true)).resolves.toBe(true);
			expect(pool.used).toBe(0);
			expect(await readdir(directory)).toEqual([]);
		},
		{ streamedBytes: 2 },
	);
});

test("concurrent closes sweep charged sources once after the last receive and before unlock", async () => {
	await withScratch(async (installation, pool) => {
		const directory = (await pool.streamed()).sourceDirectory;
		const failed = new Set<string>();
		const swept: string[] = [];
		const receiver = () =>
			createSourceReceiver(installation, pool, {
				retryDelays: [],
				async removeFile(path) {
					if (!failed.has(path)) {
						failed.add(path);
						throw new Error("Transient unlink failure.");
					}
					await rm(path);
					runtimeEntry(installation);
					swept.push(path);
				},
			});
		const first = await receiver();
		await first(attachment("1", [[1]]), 1, async () => {});
		expect(pool.used).toBe(1);

		const second = await receiver();
		const pending = attachment("2", [[2]], false);
		const receiving = second(pending, 2, async () => {});
		await pending.waiting;
		const closing = installation.close();
		expect(installation.close()).toBe(closing);
		await expect(receiving).rejects.toMatchObject({ code: "cancelled" });
		await closing;
		expect(swept.sort()).toEqual([...failed].sort());
		expect(await readdir(directory)).toEqual([]);
		expect(pool.used).toBe(0);
	});
});
