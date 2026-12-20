import { sql } from "drizzle-orm";
import type { Installation } from "./installation";

export async function blockExclusionWrites(f: { installation: Installation }, failure = "abort") {
	const refuse = failure === "abort" ? sql`RAISE(ABORT,'disk full')` : sql`RAISE(IGNORE)`;
	await f.installation.use(async (db) => {
		await db.run(sql`CREATE TRIGGER full BEFORE UPDATE ON job_result_window
			BEGIN SELECT ${refuse}; END`);
		await db.run(sql`CREATE TRIGGER blocked BEFORE INSERT ON job_result_cutoff
			BEGIN SELECT ${refuse}; END`);
		await db.run(sql`CREATE TRIGGER closed BEFORE UPDATE OF link_expires_at ON image_job
			BEGIN SELECT ${refuse}; END`);
	});
	return () =>
		f.installation.use(async (db) => {
			await db.run(sql`DROP TRIGGER full`);
			await db.run(sql`DROP TRIGGER blocked`);
			await db.run(sql`DROP TRIGGER closed`);
		});
}
