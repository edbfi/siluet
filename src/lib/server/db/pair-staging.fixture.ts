import { sql } from "drizzle-orm";
import { type DeliveryFixture, now } from "../services/gallery/original-delivery.fixture";

export async function stageOrdinary(f: DeliveryFixture, bytes = 0, id = "ordinary", due = now) {
	await f.db.use(async (db) => {
		await db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,submission_recorded_at,task_id,save_due)
			VALUES (${id},${id},'poyo',1,'{}','completed','seedream-5.5',${now},${now},${id},${due})`);
		await db.run(sql`INSERT INTO gallery_staging(job_id,bytes) VALUES (${id},${bytes})`);
	});
}
