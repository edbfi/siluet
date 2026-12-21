import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import type { ImageJob } from "../../db/image-job-store";
import { reviewSignerIn } from "../../db/review-signature";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import { seedanceProfile } from "./contracts/seedance-generation-v6";
import {
	sealSharedJob,
	sharedDistinctOutput,
	validSharedClaim,
} from "./contracts/shared-video-claim";
import { sharedReviewId } from "./review-signature";

test("a sealed Pro trial survives restart without restoring download or provider authority", async () => {
	await using f = await openDelivery();
	const id = sharedReviewId(now);
	const binding = `original-shared-single-v6:${"a".repeat(64)}`;
	const job = await f.db.use((tx) =>
		tx.get<ImageJob>(sql`INSERT INTO image_job
			(id,binding,provider,model,operation,revision,quote,accepted_unknown,state,created_at,
			submission_recorded_at,task_id,video_terms,save_seconds,save_due)
			VALUES (${id},${binding},'poyo','seedance-1.0-pro','text-to-video',1,
			'{}',0,'completed',${now - 1000},${now},'task','[]',10,${now}) RETURNING *`),
	);
	if (!job) throw Error("Missing trial job");
	const sign = await f.db.use(reviewSignerIn);
	const delivery = seedanceProfile(10);
	const stored = {
		v: 1,
		revision: "695a32515d1b52cfe63fbdee6c81f557e9e06205",
		operationKey: delivery.operationKey,
		rowDigest: delivery.rowDigest,
		delivery,
		targetDigest: "b".repeat(64),
	};
	function signed(row: ImageJob, inputTags?: string[], targetDigest = stored.targetDigest) {
		const body = inputTags ? { ...stored, targetDigest, inputTags } : stored;
		const seal = sealSharedJob(sign, row, body, "shared-single-video-claim-v1");
		const taskSeal = sign("shared-single-video-task-v1", seal, "task", now);
		return { ...row, contract: JSON.stringify({ ...body, seal, taskSeal }) };
	}
	const trial = signed(job, []);
	expect(validSharedClaim(trial, sign, "replay")).toBeTrue();
	expect(validSharedClaim(trial, sign)).toBeFalse();
	expect(sharedDistinctOutput(trial, sign)).toBeUndefined();
	for (const wrong of [
		signed(job),
		signed(job, [], ""),
		signed(job, ["c".repeat(64)]),
		signed({ ...job, binding: binding.replace("v6:", "v5:") }, []),
		{ ...trial, task_id: "other" },
	])
		expect(validSharedClaim(wrong, sign, "replay")).toBeFalse();
	await f.db.use((tx) =>
		tx.run(sql`UPDATE image_job SET contract=${trial.contract} WHERE id=${id}`),
	);
	await f.restart();
	f.start();
	await f.worker?.idle();
	const reopened = await f.db.use((tx) =>
		tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id}`),
	);
	expect(reopened).toMatchObject({ task_id: "task", save_due: now, contract: trial.contract });
	expect(f.calls).toBeEmpty();
});
