import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import sharp from "sharp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { galleryStorage } from "../gallery/storage";
import { verifyImage } from "../gallery/verify-image";
import { createScratchPool, scratchFullMessage } from "./scratch";
import { createStages } from "./stages";

test("the scratch path shared by W1 rolls back reservation and ENOSPC failures beside D9 Save staging", async () => {
	const directory = await createOwnerDirectory("siluet-w1-scratch-");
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
			const pool = createScratchPool(installation, { bytes: image.length });
			await pool.reclaim();
			const scratch = await pool.scope("image");
			expect((await stat(scratch.directory)).dev).toBe((await stat(member.staged)).dev);
			const media = {
				bytes: image,
				digest: createHash("sha256").update(image).digest("hex"),
				size: image.length,
				mime: "image/png",
				transform: "none",
				revision: 0,
				rotated: false,
				width: info.width,
				height: info.height,
			} as const;
			const scope = {
				owner: "fixture-owner",
				session: "fixture-session",
				draft: crypto.randomUUID(),
			};
			const full = Object.assign(new Error("Fixture volume full."), { code: "ENOSPC" });
			let writes = 0;
			let partial: string | undefined;
			const stages = createStages(scratch, {
				async writeFile(path, bytes) {
					if (++writes === 1) {
						partial = basename(path);
						await writeFile(path, bytes.subarray(0, 4), { flag: "wx", mode: 0o600 });
						expect((await stat(path)).size).toBe(4);
						throw full;
					}
					await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
				},
			});
			try {
				const held = scratch.reserve(1);
				try {
					await expect(stages.put(scope, media)).rejects.toThrow(scratchFullMessage);
					expect(writes).toBe(0);
					expect(pool.used).toBe(1);
					expect(await readdir(scratch.directory)).toEqual([]);
				} finally {
					held.release();
				}

				await expect(stages.put(scope, media)).rejects.toBe(full);
				expect(pool.used).toBe(0);
				expect(await readdir(scratch.directory)).toEqual([]);
				if (!partial) throw new Error("The failure did not leave a partial stage.");
				expect(await stages.openPreview(scope, partial)).toBeNull();

				const retry = await stages.put(scope, media);
				expect(await readdir(scratch.directory)).toEqual([retry.handle]);
				expect(pool.used).toBe(image.length);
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
