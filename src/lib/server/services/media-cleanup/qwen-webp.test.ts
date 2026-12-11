import { expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { localWebp } from "../../../../../tests/fixtures/local-webp";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { webpFixtures } from "../../../../../tests/fixtures/webp";
import { qwenWebpProfile } from "../../../shared/image-studio/local-webp";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { createMediaPreparation } from "./preparation";
import { prepareWebp } from "./webp";

for (const clean of [true, false]) {
	test(`Qwen bounds both sides before decoding (clean=${clean})`, async () => {
		const options = {
			clean,
			signal: new AbortController().signal,
			profile: qwenWebpProfile,
		} as const;
		for (const dimensions of [
			[383, 384],
			[384, 383],
			[3073, 384],
			[384, 3073],
		] as const) {
			const image = await localWebp(false, ...dimensions);
			await expect(prepareWebp(image.buffer, options)).rejects.toThrow("384–3,072");
		}
		const image = await localWebp(clean, 384, 3072);
		const prepared = await prepareWebp(image.buffer, options);
		expect(prepared).toMatchObject({ width: 384, height: 3072 });
		expect(prepared.bytes).toEqual(clean ? image.cleaned : image.buffer);
		await expect(prepareWebp(Buffer.alloc(10_000_001), options)).rejects.toThrow("limits");
	});
}

test("Qwen refusals and cancelled stage writes release the preparation slot and scratch", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openRuntimeInstallation(directory);
	const pool = createScratchPool(installation);
	await pool.reclaim();
	const writing = Promise.withResolvers<void>();
	const finishWrite = Promise.withResolvers<void>();
	const stages = createStages(await pool.scope("image"), {
		async writeFile(path, bytes) {
			await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
			writing.resolve();
			await finishWrite.promise;
		},
	});
	const owner = { owner: "creator", session: "fixture", draft: crypto.randomUUID() };
	const cancel = new AbortController();
	const prepare = createMediaPreparation(installation);
	const staged = (bytes: Uint8Array, signal = new AbortController().signal) =>
		prepare(
			bytes,
			signal,
			(media, stop) => stages.put(owner, media, stop),
			undefined,
			qwenWebpProfile,
		);
	try {
		const { held } = await webpFixtures();
		await expect(staged(held.animated)).rejects.toThrow("still image layout");
		expect(pool.used).toBe(0);
		const image = await localWebp(false, 384, 384);
		const cancelled = staged(image.buffer, cancel.signal);
		await writing.promise;
		expect(pool.used).toBe(image.cleaned.length);
		cancel.abort();
		finishWrite.resolve();
		await expect(cancelled).rejects.toThrow("cancelled");
		expect(pool.used).toBe(0);
		const retried = await staged(image.buffer);
		expect(retried.size).toBe(image.cleaned.length);
		await stages.discardDraft(owner);
		expect(pool.used).toBe(0);
	} finally {
		finishWrite.resolve();
		await stages.close();
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});
