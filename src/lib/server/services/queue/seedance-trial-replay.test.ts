import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import type { ImageJob } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import { createVideoAccess } from "../providers/video-access";
import { acceptedBinding } from "./acknowledgement";
import { seedanceProfile } from "./contracts/seedance-generation-v6";
import {
	sealSharedJob,
	sharedDistinctOutput,
	validSharedClaim,
} from "./contracts/shared-video-claim";
import { createDerivedVideoQueue, parseDerivedVideoRequest } from "./derived-video";
import { sharedReviewId } from "./review-signature";

const revisions = [
	"695a32515d1b52cfe63fbdee6c81f557e9e06205",
	"51e1b3557cb54ff486c8781af96f687e151aa3b3",
];
test.each(revisions)(
	"a Pro trial sealed at %s survives restart without restoring download or provider authority",
	async (revision) => {
		await using f = await openDelivery();
		const id = sharedReviewId(now);
		const sign = await f.db.use(reviewSignerIn);
		const delivery = seedanceProfile(10);
		const key = delivery.operationKey;
		const owner = "owner";
		const live = parseDerivedVideoRequest({
			operationKey: key,
			draft: {
				model: key.model,
				operation: key.operation,
				prompt: "harbour",
				options: { duration: 10, resolution: "1080p" },
			},
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});
		if (!live) throw Error("Missing Pro request");
		const reviewed = "d".repeat(64);
		const approval = (jobId: string) =>
			sign("shared-single-video-review-v1", jobId, reviewed, owner, key, live.draft, 1, 0);
		const submit = (jobId: string) => ({
			...live,
			token: [jobId, reviewed, approval(jobId)].join("."),
		});
		const binding = `original-shared-single-v6:${acceptedBinding(sign, approval(id), false, false)}`;
		const job = await f.db.use((tx) =>
			tx.get<ImageJob>(sql`INSERT INTO image_job
			(id,binding,provider,model,operation,revision,quote,accepted_unknown,state,created_at,
			submission_recorded_at,task_id,video_terms,save_seconds,save_due)
			VALUES (${id},${binding},'poyo','seedance-1.0-pro','text-to-video',1,
			'{}',0,'completed',${now - 1000},${now},'task','[]',10,${now}) RETURNING *`),
		);
		if (!job) throw Error("Missing trial job");
		const stored = {
			v: 1,
			candidateStamp: `${"a".repeat(40)} ${"b".repeat(40)} seedance-pro-candidate`,
			adapter: "poyo-video-v1",
			statusRoute: "GET /api/generate/status/{task_id}",
			result: { envelope: "poyo-video-v1", responseModel: "none" },
			revision,
			operationKey: delivery.operationKey,
			rowDigest: delivery.rowDigest,
			delivery,
			targetDigest: "b".repeat(64),
		};
		function signed(
			row: ImageJob,
			inputTags?: string[],
			targetDigest = stored.targetDigest,
			fields: Record<string, unknown> = {},
		) {
			const body = inputTags ? { ...stored, targetDigest, inputTags, ...fields } : stored;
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
			signed(job, [], undefined, { candidateStamp: undefined }),
			signed(job, [], undefined, { candidateStamp: "HEAD" }),
			signed(job, [], undefined, { adapter: "other" }),
			signed(job, [], undefined, { revision: "0460d4a05d59ca95e0b82b8c4d84cbfe0c76c41e" }),
			signed(job, [], undefined, { frames: [] }),
			signed(job, ["c".repeat(64)]),
			signed({ ...job, save_seconds: 45, binding: binding.replace("v6:", "v5:") }, []),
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
		const queue = await createDerivedVideoQueue(
			f.db,
			createVideoAccess(f.db, providerStore(f.db)),
			async () => {
				f.calls.push("dispatch");
			},
			{
				feeds: async () => {
					throw Error("Replay read a live price");
				},
				rows: {
					row() {
						throw Error("Replay read a live row");
					},
					schemas() {
						throw Error("Replay read live schemas");
					},
				},
			},
		);
		expect(await queue.submit(owner, submit(id))).toEqual({ jobId: id });
		expect(await queue.submit("other", submit(id))).toEqual({ error: "invalid" });
		expect(await queue.submit(owner, { ...submit(id), acceptUnknown: true })).toEqual({
			error: "invalid",
		});
		expect(await queue.submit(owner, submit(sharedReviewId(now)))).toEqual({ error: "stale" });
		expect(f.calls).toBeEmpty();
	},
);
