import { copyFile, readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import { saveIntentStore } from "../../src/lib/server/db/save-intent";
import { galleryStorage } from "../../src/lib/server/services/gallery/storage";
import type { GalleryFixture } from "../fixtures/gallery-bounds";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import type { TextFrameScenario } from "../fixtures/video/text-frame-cases";
import { writeTextFrameClip } from "../fixtures/video/text-frame-mp4";

export async function seedDelivery(
	directory: string,
	path: string,
	scenario: TextFrameScenario,
	image?: GalleryFixture,
	videoCopies = 1,
) {
	const video = await writeTextFrameClip(path, scenario.shape);
	return publishDelivery(directory, path, scenario.model, video, image, videoCopies);
}

export async function publishDelivery(
	directory: string,
	path: string,
	model: string,
	video: Awaited<ReturnType<typeof writeTextFrameClip>>,
	image?: GalleryFixture,
	videoCopies = 1,
	videoProvider: "poyo" | "toapis" = "poyo",
) {
	const db = await openRuntimeInstallation(directory);
	try {
		await providerStore(db).save("poyo", providerFixtureKeys.poyo, Date.now(), true, 0);
		const storage = galleryStorage(db);
		const claim = async (model: string, operation: string, provider = "poyo") => {
			const id = crypto.randomUUID();
			const token = crypto.randomUUID();
			await db.use((tx) =>
				tx.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,save_due)
				VALUES (${id},${id},${provider},1,'{}','completed',${model},${operation},0,120000,0)`),
			);
			expect(await saveIntentStore(db).claim(id, token, Date.now())).toBeTruthy();
			return { id, token };
		};
		const videos: string[] = [];
		for (let i = 0; i < videoCopies; i++) {
			const { id, token } = await claim(model, "text-to-video", videoProvider);
			const from = i === videoCopies - 1 ? path : `${path}.${i}`;
			if (from !== path) await copyFile(path, from);
			expect(
				await storage.publishVideo(id, from, token, {
					...video,
					duration: video.seconds,
					size: video.bytes,
					digest: video.sha256,
				}),
			).toBe("saved");
			videos.push(id);
		}
		const images: { id: string; bytes: number; sha256: string }[] = [];
		if (image) {
			const bytes = await readFile(image.path);
			for (let i = 0; i < 2; i++) {
				const { id, token } = await claim("kling-4.0-image", "text-to-image");
				expect(await storage.publish(id, token, bytes, image)).toBe("saved");
				images.push({ id, bytes: image.size, sha256: image.sha256 });
			}
		}
		return { video, id: videos[0], videos, images };
	} finally {
		await db.close();
	}
}
