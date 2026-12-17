import { sql } from "drizzle-orm";
import type { Installation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { type createDerivedVideoQueue, parseDerivedVideoRequest } from "./derived-video";

export async function seedVideoAccess(
	db: Installation,
	credential: string,
	now: number,
	models: readonly string[],
) {
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded',${JSON.stringify(models)})`),
	);
}

export async function reviewVideo(
	queue: Awaited<ReturnType<typeof createDerivedVideoQueue>>,
	draft: object,
) {
	const input = parseDerivedVideoRequest(draft, "review");
	if (!input) throw new Error("Missing draft.");
	const reviewed = await queue.review("owner", input);
	if (!("token" in reviewed)) throw new Error(`Missing Review: ${JSON.stringify(reviewed)}`);
	const click = parseDerivedVideoRequest(
		{ ...draft, token: reviewed.token, acceptUnknown: true },
		"submit",
	);
	if (!click) throw new Error("Missing claim.");
	return { reviewed, click };
}

export async function settle(api: { autoSave: { idle(): Promise<void> } }) {
	await Bun.sleep(5);
	await api.autoSave.idle();
}

export const jobRow = (db: Installation, id: string) =>
	db.use((c) =>
		c.get<{
			business_id: string | null;
			video_poll_deadline: number | null;
			task_id: string | null;
			submission_recorded_at: number | null;
			contract: string;
			video_terms: string;
			save_seconds: number;
		}>(sql`SELECT business_id, video_poll_deadline, task_id, submission_recorded_at, contract,
			video_terms, save_seconds FROM image_job WHERE id=${id}`),
	);
