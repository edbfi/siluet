import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openInstallation } from "./installation";

async function refusedByCheck(write: Promise<unknown>) {
	const error = await write.then(
		() => null,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(Error);
	expect(String((error as Error).cause ?? error)).toMatch(/CHECK/i);
}

test("Gallery admits still WebP and enforces the video constraints", async () => {
	const directory = await createOwnerDirectory();
	try {
		const installation = await openInstallation(directory);
		try {
			const insert = (id: string, mime: string, duration: number | null, identity: string | null) =>
				installation.use((db) =>
					db.run(sql`INSERT INTO gallery_image
						(job_id,state,mime,width,height,size,digest,saved_at,duration,file_identity)
						VALUES (${id},'saved',${mime},3,2,60,'d',8,${duration},${identity})`),
				);
			await insert("webp", "image/webp", null, null);
			expect(
				await installation.use((db) =>
					db.get(sql`SELECT mime FROM gallery_image WHERE job_id='webp'`),
				),
			).toEqual({ mime: "image/webp" });
			for (const mime of ["image/gif", "image/avif", "image/WEBP", "video/webm"])
				await refusedByCheck(insert(`other-${mime}`, mime, null, null));
			// Video keeps its 61-second ceiling, a positive duration and a file identity.
			await insert("at-ceiling", "video/mp4", 61, "7/8/9");
			await refusedByCheck(insert("over-ceiling", "video/mp4", 61.01, "7/8/9"));
			await refusedByCheck(insert("no-duration", "video/mp4", null, "7/8/9"));
			await refusedByCheck(insert("zero-duration", "video/mp4", 0, "7/8/9"));
			await refusedByCheck(insert("no-identity", "video/mp4", 5, null));
			await refusedByCheck(
				installation.use((db) =>
					db.run(sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
						VALUES ('bad-state','held','image/webp',1,1,1,'d',9)`),
				),
			);
		} finally {
			await installation.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);
