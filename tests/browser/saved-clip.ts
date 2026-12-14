import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import { saveIntentStore } from "../../src/lib/server/db/save-intent";
import { galleryStorage } from "../../src/lib/server/services/gallery/storage";
import { verifyVideoFile } from "../../src/lib/server/services/video-media/verify-video";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { h264Aac } from "../fixtures/video/mp4-boxes";

export async function savedClip(directory: string) {
	const db = await openRuntimeInstallation(directory);
	try {
		const id = crypto.randomUUID();
		const token = crypto.randomUUID();
		await providerStore(db).save("poyo", providerFixtureKeys.poyo, Date.now(), true, 0);
		await db.use((tx) =>
			tx.run(sql`INSERT INTO image_job
(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,save_due)
VALUES (${id},${id},'poyo',1,'{}','completed','h3-max','text-to-video',0,120000,0)`),
		);
		await saveIntentStore(db).claim(id, token, Date.now());
		const bytes = h264Aac();
		const path = join(directory, "saved.mp4");
		await writeFile(path, bytes);
		const info = await verifyVideoFile(path, 15);
		expect(
			await galleryStorage(db).publishVideo(id, path, token, {
				...info,
				size: bytes.length,
				digest: createHash("sha256").update(bytes).digest("hex"),
			}),
		).toBe("saved");
		await providerStore(db).remove("poyo");
		return `/gallery/${id}`;
	} finally {
		await db.close();
	}
}
