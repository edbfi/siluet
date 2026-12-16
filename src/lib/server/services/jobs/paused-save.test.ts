import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { delivery, now, openDelivery } from "../gallery/original-delivery.fixture";
import { videoInput, videoQueue } from "../gallery/single-delivery.fixture";
import { createJobTracking, type ResultDelivery } from "./tracking";

test("Retry resumes a paused H3 recovery without renewing its first cutoff or spending a try", async () => {
	await using f = await openDelivery();
	const queue = await videoQueue(f, undefined, undefined, undefined, true);
	const input = videoInput();
	const { token } = await queue.review("owner", input);
	const id = token.split(".")[0];
	await queue.submit("owner", { ...input, token, acceptTerms: true });
	await f.complete(id);
	const outcome = JSON.stringify({ retryUntil: now + 86_400_000 });
	await f.db.use((tx) =>
		tx.run(
			sql`UPDATE image_job SET save_tries=1,save_attempt='attempt',save_outcome=${outcome} WHERE id=${id}`,
		),
	);
	let time = now + 5000;
	const handoffs: (ResultDelivery | null)[] = [];
	let reads = 0;
	const jobs = createJobTracking(f.db, providerStore(f.db), {
		now: () => time,
		onDelivery: (_, link) => handoffs.push(link),
		fetch: async () => {
			reads++;
			return Response.json({
				code: 200,
				data: {
					task_id: reads <= 2 ? "another-task" : delivery.taskId,
					status: "finished",
					files: [{ file_type: "video", file_url: delivery.url }],
				},
			});
		},
	});
	try {
		expect(await jobs.readForSave(id, "attempt")).toEqual({
			kind: "paused",
			note: "unknown-status",
		});
		time += 5000;
		expect(await jobs.refreshPausedSave(id)).toBe(false);
		expect(handoffs).toBeEmpty();
		expect(await imageJobStore(f.db).get(id)).toMatchObject({
			task_id: delivery.taskId,
			pause_reason: "unknown-status",
			save_due: now,
			save_tries: 1,
			save_outcome: outcome,
		});
		time += 5000;
		expect(await jobs.refreshPausedSave(id)).toBe(true);
		expect(reads).toBe(3);
		expect(handoffs).toEqual([{ ...delivery, jobId: id, observedAt: time }]);
		expect(await imageJobStore(f.db).get(id)).toMatchObject({
			task_id: delivery.taskId,
			pause_reason: null,
			save_due: now,
			save_hold: null,
			save_tries: 1,
			save_attempt: null,
			save_outcome: outcome,
		});
	} finally {
		await jobs.close();
	}
});
