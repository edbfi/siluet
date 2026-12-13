import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import type { RequestEvent } from "@sveltejs/kit";
import sharp from "sharp";
import { pcmFormat, pcmSamples, wave } from "../../../../../tests/fixtures/audio/wav";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { stageGenerationHeader } from "../../../shared/media-staging/descriptor";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { galleryStorage } from "../gallery/storage";
import { verifyImage } from "../gallery/verify-image";
import { createWavPreparation } from "../media-cleanup/preparation";
import { stageFile } from "./http";
import { createScratchPool, scratchFullMessage } from "./scratch";
import { createStages } from "./stages";

test("shared scratch rolls back a WAV blocked by image staging, ENOSPC, corruption and timeout beside D9 Save staging", async () => {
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
			const pool = createScratchPool(installation, { bytes: bytes.length });
			await pool.reclaim();
			const scratch = await pool.scope("image");
			expect((await stat(scratch.directory)).dev).toBe((await stat(member.staged)).dev);
			const draft = crypto.randomUUID();
			let elapsed = 0;
			const monotonic = () => performance.now() + elapsed;
			const prepareLocalWav = createWavPreparation(installation, {
				monotonic,
				readCleaning: async () => ({ enabled: true, revision: 0 }),
			});
			const full = Object.assign(new Error("Fixture volume full."), { code: "ENOSPC" });
			let writes = 0;
			let partial: string | undefined;
			const stages = createStages(scratch, {
				monotonic,
				async writeFile(path, bytes) {
					if (bytes[0] === 137) {
						await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
						return;
					}
					if (++writes === 1) {
						partial = basename(path);
						await writeFile(path, bytes.subarray(0, 4), { flag: "wx", mode: 0o600 });
						expect((await stat(path)).size).toBe(4);
						throw full;
					}
					if (writes === 2) {
						const changed = new Uint8Array(bytes);
						changed[changed.length - 1] ^= 1;
						await writeFile(path, changed, { flag: "wx", mode: 0o600 });
						return;
					}
					await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
					if (writes === 3) elapsed += 30_000;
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
					bytes: image,
					digest: createHash("sha256").update(image).digest("hex"),
					size: image.length,
					mime: "image/png",
					transform: "none",
					revision: 0,
					rotated: false,
					width: info.width,
					height: info.height,
				});
				try {
					expect(await (await stage()).json()).toMatchObject({
						error: scratchFullMessage,
						code: "stage",
					});
					expect(writes).toBe(0);
					expect(pool.used).toBe(image.length);
					expect(await readdir(scratch.directory)).toEqual([held.handle]);
				} finally {
					await stages.discardDraft(imageScope);
				}

				for (const declared of [bytes.length - 1, bytes.length + 1])
					expect(await (await stage(declared)).json()).toMatchObject({ code: "attachment-length" });
				expect(writes).toBe(0);
				expect(pool.used).toBe(0);
				expect(await readdir(scratch.directory)).toEqual([]);

				expect(await (await stage()).json()).toMatchObject({
					error: "WAV preparation unavailable.",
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
