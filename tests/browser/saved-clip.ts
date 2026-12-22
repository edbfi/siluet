import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import { saveIntentStore } from "../../src/lib/server/db/save-intent";
import { galleryStorage } from "../../src/lib/server/services/gallery/storage";
import { verifyImage } from "../../src/lib/server/services/gallery/verify-image";
import {
	happyWanPreviewTrial,
	seedanceProPreviewTrial,
} from "../../src/lib/server/services/video-media/limits";
import { verifyVideoFile } from "../../src/lib/server/services/video-media/verify-video";
import { largeProfile } from "../../src/lib/shared/gallery/limits";
import type { GalleryFixture } from "../fixtures/gallery-bounds";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { writeWideClip } from "../fixtures/video/wide-preview";

export async function savedClip(directory: string) {
	return (await savedMedia(directory)).clip;
}

export async function savedMedia(
	directory: string,
	png67?: GalleryFixture,
	wide?: Parameters<typeof writeWideClip>[1],
) {
	const pro = wide?.seconds === 11;
	const db = await openRuntimeInstallation(directory);
	try {
		await providerStore(db).save("poyo", providerFixtureKeys.poyo, Date.now(), true, 0);
		const claim = async (model: string, operation: string) => {
			const id = crypto.randomUUID();
			const token = crypto.randomUUID();
			await db.use((tx) =>
				tx.run(sql`INSERT INTO image_job
(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,save_due)
VALUES (${id},${id},'poyo',1,'{}','completed',${model},${operation},0,120000,0)`),
			);
			expect(await saveIntentStore(db).claim(id, token, Date.now())).toBeTruthy();
			return { id, token };
		};
		const { id, token } = await claim(
			pro ? "seedance-1.0-pro" : wide ? "happywan" : "h3-max",
			"text-to-video",
		);
		const path = join(directory, "saved.mp4");
		const fixture = wide ? await writeWideClip(path, wide) : await smallClip(path);
		const info = await verifyVideoFile(
			path,
			pro ? seedanceProPreviewTrial : wide ? happyWanPreviewTrial : 15,
		);
		expect(
			await galleryStorage(db).publishVideo(id, path, token, {
				...info,
				size: fixture.bytes,
				digest: fixture.sha256,
			}),
		).toBe("saved");
		let image: string | undefined;
		if (png67) {
			const job = await claim("kling-4.0-image", "text-to-image");
			const png = await readFile(png67.path);
			const verified = await verifyImage(png, largeProfile);
			expect(await galleryStorage(db).publish(job.id, job.token, png, verified)).toBe("saved");
			image = job.id;
		}
		if (!wide) await providerStore(db).remove("poyo");
		return { clip: `/gallery/${id}`, clipBytes: fixture.bytes, image };
	} finally {
		await db.close();
	}
}

async function smallClip(path: string) {
	const bytes = h264Aac();
	await writeFile(path, bytes);
	return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}
