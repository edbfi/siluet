import { expect, test } from "bun:test";
import { readdir, rm, writeFile } from "node:fs/promises";
import { briaGif, gifForReview } from "../../../../../tests/fixtures/bria-gif";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { createMediaPreparation } from "./preparation";

test.each([true, false])(
	"GIF refusal and cancellation release staging bytes, clean=%s",
	async (clean) => {
		const directory = await createOwnerDirectory();
		const installation = await openRuntimeInstallation(directory);
		try {
			const pool = createScratchPool(installation);
			await pool.reclaim();
			const scratch = await pool.scope("image");
			const started = Promise.withResolvers<void>();
			const resume = Promise.withResolvers<void>();
			const { original, cleaned } = gifForReview();
			const stages = createStages(scratch, {
				async writeFile(path, bytes) {
					started.resolve();
					await resume.promise;
					await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
				},
			});
			try {
				const signal = new AbortController();
				const scope = { owner: "fixture", session: "fixture", draft: crypto.randomUUID() };
				const prepare = createMediaPreparation(installation, {
					allowGif: true,
					readCleaning: async () => ({ enabled: clean, revision: 0 }),
				});
				const commit: Parameters<typeof prepare>[2] = (media, stop) =>
					stages.put(scope, media, stop);
				await expect(
					prepare(briaGif({ extraImage: true }), signal.signal, commit),
				).rejects.toMatchObject({ code: "declined" });
				expect(pool.used).toBe(0);
				const pending = prepare(original, signal.signal, commit);
				pending.catch(() => {});
				await started.promise;
				expect(pool.used).toBe((clean ? cleaned : original).length);
				signal.abort();
				resume.resolve();
				await expect(pending).rejects.toMatchObject({ code: "cancelled" });
				expect(pool.used).toBe(0);
				expect(await readdir(scratch.directory)).toEqual([]);
				await prepare(original, new AbortController().signal, commit);
				expect(pool.used).toBe((clean ? cleaned : original).length);
				await stages.discardDraft(scope);
				expect(pool.used).toBe(0);
			} finally {
				resume.resolve();
				await stages.close();
			}
		} finally {
			await installation.close();
			await rm(directory, { recursive: true, force: true });
		}
	},
);
