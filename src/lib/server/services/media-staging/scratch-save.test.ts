import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { open, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { RequestEvent } from "@sveltejs/kit";
import sharp from "sharp";
import { pcmFormat, pcmSamples, wave } from "../../../../../tests/fixtures/audio/wav";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { stageGenerationHeader } from "../../../shared/media-staging/descriptor";
import { openRuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { galleryStorage } from "../gallery/storage";
import { verifyImage } from "../gallery/verify-image";
import { acquirePreparation } from "../media-cleanup/preparation";
import { createStreamedWavPreparation } from "../media-cleanup/wav-preparation";
import { stageFile } from "./http";
import { createScratchPool, scratchFullMessage } from "./scratch";
import { createStages } from "./stages";

test("shared scratch rolls back a streamed WAV on pool exhaustion, ENOSPC, corruption and timeout beside D9 Save staging", async () => {
	const directory = await createOwnerDirectory("siluet-shared-scratch-");
	const installation = await openRuntimeInstallation(directory);
	try {
		const image = await sharp({
			create: { width: 4, height: 4, channels: 3, background: "blue" },
		})
			.png()
			.toBuffer();
		const info = await verifyImage(image);
		const attempt = galleryStorage(installation).imageSetAttempt(
			crypto.randomUUID(),
			crypto.randomUUID(),
			orderedSetSave(3, ["image/png"], "8k"),
		);
		try {
			const member = await attempt.stage(1, image, info);
			const bytes = wave([
				["fmt ", pcmFormat()],
				["data", pcmSamples(16_000, 1, 16)],
			]);
			const pool = createScratchPool(installation, { streamedBytes: 2 * bytes.length });
			await pool.reclaim();
			const imageScratch = await pool.scope("image");
			const scratch = await pool.streamed();
			expect((await stat(scratch.directory)).dev).toBe((await stat(member.staged)).dev);
			const draft = crypto.randomUUID();
			let elapsed = 0;
			const monotonic = () => performance.now() + elapsed;
			const prepareLocalWav = await createStreamedWavPreparation(installation, pool, {
				monotonic,
				readCleaning: async () => ({ enabled: true, revision: 0 }),
			});
			const full = Object.assign(new Error("Fixture volume full."), { code: "ENOSPC" });
			let writes = 0;
			let partial: string | undefined;
			const stages = createStages(imageScratch, {
				streamed: scratch,
				monotonic,
				async writeStreamed(file, write) {
					if (++writes === 1) {
						partial = (await readdir(scratch.directory))[0];
						await file.write(bytes.subarray(0, 4), 0, 4, 0);
						expect((await file.stat()).size).toBe(4);
						throw full;
					}
					const digest = await write(file);
					if (writes === 2) await file.write(new Uint8Array([0xff]), 0, 1, bytes.length - 1);
					if (writes === 3) elapsed += 30_000;
					return digest;
				},
			});
			const stage = (declared = bytes.length) =>
				stageFile(
					{
						request: new Request(`https://studio.test/video/files/${draft}/audio`, {
							method: "POST",
							headers: {
								"content-type": "application/octet-stream",
								"content-length": String(declared),
								[stageGenerationHeader]: "7",
							},
							body: bytes,
						}),
						params: { draft },
						locals: {
							session: { username: "fixture-owner", digest: "fixture-session" },
							studio: {
								stages,
								prepareLocalWav,
								access: { live: async () => "fixture-owner" },
								cleaning: { read: async () => null },
							},
						},
					} as unknown as RequestEvent,
					"audio",
				);
			try {
				const imageScope = {
					owner: "fixture-owner",
					session: "fixture-session",
					draft: crypto.randomUUID(),
				};
				const held = await stages.put(imageScope, {
					bytes: new Uint8Array(image),
					digest: createHash("sha256").update(image).digest("hex"),
					size: image.length,
					mime: "image/png",
					transform: "none",
					revision: 0,
					rotated: false,
					width: info.width,
					height: info.height,
				});
				const heldSpace = scratch.reserve(1);
				try {
					expect(await (await stage()).json()).toMatchObject({
						error: scratchFullMessage,
						code: "stage",
					});
					expect(writes).toBe(0);
					expect(pool.used).toBe(image.length + 1);
					expect(await readdir(imageScratch.directory)).toEqual([held.handle]);
					expect(await readdir(scratch.directory)).toEqual([]);
					expect(await readdir(scratch.sourceDirectory)).toEqual([]);
				} finally {
					heldSpace.release();
					await stages.discardDraft(imageScope);
				}

				for (const declared of [bytes.length - 1, bytes.length + 1])
					expect(await (await stage(declared)).json()).toMatchObject({ code: "attachment-length" });
				expect(writes).toBe(0);
				expect(pool.used).toBe(0);
				expect(await readdir(scratch.directory)).toEqual([]);

				expect(await (await stage()).json()).toMatchObject({
					error: scratchFullMessage,
				});
				expect(pool.used).toBe(0);
				expect(await readdir(scratch.directory)).toEqual([]);
				if (!partial) throw new Error("The failure did not leave a partial stage.");
				expect(
					await stages.openPreview(
						{ owner: "fixture-owner", session: "fixture-session", draft },
						partial,
					),
				).toBeNull();

				expect(await (await stage()).json()).toMatchObject({
					error: "Staged file changed.",
					code: "stage",
				});
				expect(pool.used).toBe(0);
				expect(await readdir(scratch.directory)).toEqual([]);

				expect(await (await stage()).json()).toMatchObject({ code: "timeout" });
				expect(pool.used).toBe(0);
				expect(await readdir(scratch.directory)).toEqual([]);

				const accepted = await stage();
				expect(accepted.status).toBe(200);
				const { stage: retry } = await accepted.json();
				expect(retry.generation).toBe(7);
				const replay = await stage();
				expect(replay.status).toBe(422);
				expect(await replay.json()).toEqual({
					code: "stage",
					error: "Stage unavailable.",
					enabled: true,
					revision: 0,
				});
				expect(await readdir(scratch.directory)).toEqual([retry.handle]);
				expect(pool.used).toBe(bytes.length);
				expect(await Bun.file(member.staged).bytes()).toEqual(new Uint8Array(image));
			} finally {
				await stages.close();
			}
			expect(pool.used).toBe(0);
			expect(await readdir(scratch.directory)).toEqual([]);
		} finally {
			await attempt.cleanup();
		}
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});

test("the guarded stage handler waits for preparation after receiving and rolls back a cancelled or busy wait", async () => {
	const directory = await createOwnerDirectory("siluet-wav-slot-");
	const installation = await openRuntimeInstallation(directory);
	try {
		const scratch = createScratchPool(installation);
		await scratch.reclaim();
		const av = await scratch.streamed();
		const stages = createStages(await scratch.scope("image"), { streamed: av });
		const setting = { enabled: true, revision: 0 };
		const blocked = Promise.withResolvers<typeof setting>();
		const reading = Promise.withResolvers<void>();
		let blockRead = false;
		let reads = 0;
		const readCleaning = async () => {
			reads++;
			if (!blockRead) return setting;
			reading.resolve();
			return blocked.promise;
		};
		const prepareLocalWav = await createStreamedWavPreparation(installation, scratch, {
			waitMs: 200,
			deadlineMs: 200,
			readCleaning,
		});
		const bytes = wave([
			["fmt ", pcmFormat()],
			["data", pcmSamples(16_000)],
			["JUNK", Buffer.from("private!")],
		]);
		const post = (live = async () => "fixture-owner") => {
			const draft = crypto.randomUUID();
			const requestAbort = new AbortController();
			const request = new Request(`https://studio.test/video/files/${draft}/audio`, {
				method: "POST",
				headers: {
					"content-type": "application/octet-stream",
					"content-length": String(bytes.length),
					[stageGenerationHeader]: "1",
				},
				body: bytes,
				signal: requestAbort.signal,
			});
			const timings: number[] = [];
			const received = Promise.withResolvers<void>();
			const response = stageFile(
				{
					request,
					params: { draft },
					locals: {
						session: { username: "fixture-owner", digest: "fixture-session" },
						studio: {
							stages,
							prepareLocalWav,
							access: { live },
							cleaning: { read: readCleaning },
						},
					},
					platform: {
						server: {
							timeout(seen: Request, seconds: number) {
								expect(seen).toBe(request);
								timings.push(seconds);
								if (seconds === 65) received.resolve();
							},
						},
					},
				} as unknown as RequestEvent,
				"audio",
			);
			return { timings, received: received.promise, response, abort: () => requestAbort.abort() };
		};
		try {
			using slot = acquirePreparation(installation);
			const waiting = post();
			await waiting.received;
			expect(waiting.timings).toEqual([35, 65]);
			expect(scratch.used).toBe(bytes.length);
			blockRead = true;
			const refused = post();
			const bounded = (response: Promise<Response>) =>
				Promise.race([
					response.then((reply) => reply.json()),
					Bun.sleep(600).then(() => "response did not settle"),
				]);
			expect(await bounded(refused.response)).toMatchObject({
				code: "busy",
				enabled: null,
				revision: null,
			});
			expect(refused.timings).toEqual([35]);
			expect(reads).toBe(0);
			waiting.abort();
			expect(await (await waiting.response).json()).toMatchObject({ code: "cancelled" });
			expect(await readdir(av.sourceDirectory)).toEqual([]);
			expect(scratch.used).toBe(0);
			const timeout = post();
			await timeout.received;
			expect(await (await timeout.response).json()).toMatchObject({ code: "busy" });
			expect(scratch.used).toBe(0);
			expect(await readdir(av.sourceDirectory)).toEqual([]);

			const waitingSlot = runtimeEntry(installation).preparation?.settled;
			slot.release();
			await waitingSlot;
			for (const position of [44, bytes.length - 1]) {
				using held = acquirePreparation(installation);
				const changed = post();
				await changed.received;
				const [path] = await readdir(av.sourceDirectory);
				{
					await using source = await open(join(av.sourceDirectory, path), "r+");
					await source.write(Uint8Array.of(bytes[position] ^ 1), 0, 1, position);
				}
				blockRead = false;
				held.release();
				expect(await (await changed.response).json()).toMatchObject({ code: "verification" });
				expect(scratch.used).toBe(0);
				expect(await readdir(av.sourceDirectory)).toEqual([]);
				expect(await readdir(av.directory)).toEqual([]);
			}

			blockRead = true;
			const stalled = post();
			await reading.promise;
			const preparation = runtimeEntry(installation).preparation;
			expect(await bounded(stalled.response)).toMatchObject({
				code: "timeout",
				enabled: null,
				revision: null,
			});
			expect(reads).toBe(3);
			expect(runtimeEntry(installation).preparation).toBe(preparation);
			expect(scratch.used).toBe(0);
			expect(await readdir(av.sourceDirectory)).toEqual([]);
			expect(await readdir(av.directory)).toEqual([]);
			blockRead = false;
			blocked.resolve(setting);
			await preparation?.settled;

			// A blocked session read during publication must not extend the preparation deadline.
			const session = Promise.withResolvers<string>();
			let checked = 0;
			const publishing = post(async () => (++checked === 1 ? "fixture-owner" : session.promise));
			try {
				expect(await bounded(publishing.response)).toMatchObject({ code: "timeout" });
				expect(checked).toBe(2);
				expect(scratch.used).toBe(0);
				expect(await readdir(av.sourceDirectory)).toEqual([]);
				expect(await readdir(av.directory)).toEqual([]);
			} finally {
				session.resolve("fixture-owner");
				await publishing.response;
			}

			const success = post();
			await success.received;
			expect((await success.response).status).toBe(200);
			expect(scratch.used).toBe(bytes.length - 16);
			expect(await readdir(av.sourceDirectory)).toEqual([]);
		} finally {
			blocked.resolve(setting);
			await stages.close();
		}
		expect(scratch.used).toBe(0);
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});
