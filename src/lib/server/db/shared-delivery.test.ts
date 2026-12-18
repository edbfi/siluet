import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { now, openDelivery } from "../services/gallery/original-delivery.fixture";
import { sharedClosed } from "../services/queue/contracts/shared-video-binding";
import { sharedReviewId } from "../services/queue/review-signature";
import type { ImageJob } from "./image-job-store";
import { sameDelivery } from "./job-delivery";
import { offlineTrial, originalWorkEnabled } from "./set-retry";

test("shared delivery rejects a stale snapshot after a change to the agreement or its clocks", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	await f.db.use(async (tx) => {
		const job = await tx.get<ImageJob>(sql`INSERT INTO image_job
			(id,binding,provider,model,operation,revision,quote,accepted_unknown,state,created_at,
			submission_recorded_at,task_id,video_terms,save_seconds)
			VALUES (${id},'original-shared-single-v1:example','poyo','happywan','text-to-video',1,
			'{}',1,'completed',${now - 1000},${now},'task','[]',45) RETURNING *`);
		if (!job) throw Error("Missing shared job");
		const matches = async (before: ImageJob) =>
			!!(await tx.get(sql`SELECT id FROM image_job WHERE ${sameDelivery(before)}`));
		expect(await matches(job)).toBe(true);
		for (const changed of [
			{ quote: '{"status":"unknown"}' },
			{ accepted_unknown: 0 },
			{ created_at: now - 1 },
			{ submission_recorded_at: now + 1 },
			{ file_owner: "other" },
			{ uncertain_from: now },
			{ retry_state: "ready" as const },
		]) {
			expect(await matches({ ...job, ...changed }), Object.keys(changed)[0]).toBe(false);
		}
	});
});

test("SQL and Jobs enable only matching production shared versions", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	const digest = "a".repeat(64);
	await f.db.use(async (tx) => {
		for (const marker of [1, 2, 3, 4, 5, null]) {
			const binding = marker ? `original-shared-single-v${marker}:${digest}` : digest;
			for (const version of [1, 2, 3, 4, 5, null]) {
				const contract = JSON.stringify({
					delivery: { version, issuer: "shared-original", kind: "single-video" },
				});
				const live = marker === version && (version === 2 || version === 3 || version === 4);
				const result = await tx.get(sql`WITH image_job(id,binding,contract) AS
					(VALUES (${id},${binding},${contract}))
					SELECT ${originalWorkEnabled} AS enabled, ${offlineTrial} AS trial FROM image_job`);
				expect(result).toEqual({
					enabled: Number(live),
					trial: Number(marker === 1 && version === 1),
				});
				expect(sharedClosed({ id, binding, contract })).toBe(!live);
			}
		}
	});
});
