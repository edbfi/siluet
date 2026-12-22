import { sql } from "drizzle-orm";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { type ImageJob, jobsNeedCredential } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { requestImageJson } from "../../providers/image-job";
import { decodeHappyWanPair } from "../../providers/toapis/video/happywan-pair";
import { type DeliveryFixture, now } from "../gallery/original-delivery.fixture";
import { acknowledgePair, issuePairClaim, pairBinding } from "./contracts/happywan-pair-claim";
import { happyWanPairProfile } from "./contracts/happywan-pair-v2";
import { sharedReviewId } from "./review-signature";
import type { VideoTarget } from "./video";

export const settings = {
	model: "happywan",
	duration: 5,
	resolution: "1080p",
	ratio: "16:9",
	audio: true,
	watermark: false,
	reference_task_type: "auto",
	disable_nsfw: false,
	output_format: "mp4",
	return_last_frame: true,
};
export const target = {
	provider: "toapis",
	body: { ...settings, prompt: "Wind in the grass" },
	business: null,
	objects: ["generation.task"],
} as const satisfies VideoTarget;

export async function pairFixture(db: DeliveryFixture["db"]) {
	const profile = happyWanPairProfile(settings);
	if (!profile) throw Error("Invalid profile");
	const id = sharedReviewId(now);
	const sign = await db.use(reviewSignerIn);
	const binding = pairBinding(sign("accepted-pair", id));
	const row = await db.use((tx) =>
		tx.get<ImageJob>(sql`INSERT INTO image_job
			(id,binding,provider,model,operation,revision,quote,accepted_unknown,state,created_at,video_terms,save_seconds)
			VALUES (${id},${binding},'toapis','happywan','text-to-video',1,'{"status":"unknown"}',1,'submitting',${now},'["fixture"]',45) RETURNING *`),
	);
	if (!row) throw Error("Missing row");
	const key = "offline-credential";
	const issued = issuePairClaim(sign, row, profile, target, key);
	if (!issued) throw Error("Missing pair");
	return {
		job: { ...row, contract: issued.contract },
		profile,
		sign,
		dispatch: { target, key, proof: issued.proof },
	};
}

const task = "task_pair";

export async function completedPair(db: DeliveryFixture["db"]) {
	const { job, sign, dispatch } = await pairFixture(db);
	await providerStore(db).save("toapis", dispatch.key, now, false, 0);
	const recorded = now + 1000;
	const contract = acknowledgePair(job, sign, task, recorded);
	if (!contract) throw Error("No signed receipt");
	const completed = await db.use((tx) =>
		tx.get<ImageJob>(sql`UPDATE image_job SET state='completed',completion_seen=1,
			contract=${contract},task_id=${task},dispatch_started_at=${now},
			submission_recorded_at=${recorded} WHERE id=${job.id} RETURNING *`),
	);
	if (!completed) throw Error("Missing completed pair");
	return completed;
}

/** Whether Settings warns before a key change. Only the polling archive counts pairs. */
export async function keyNeeded(
	db: DeliveryFixture["db"],
	at: number,
	pairs?: boolean,
	provider: "toapis" | "poyo" = "toapis",
) {
	const row = await db.use((tx) =>
		tx.get<{ needed: number }>(
			sql`SELECT ${jobsNeedCredential(provider, at, false, pairs)} AS needed`,
		),
	);
	return row?.needed;
}

export const pairFiles = {
	url: "https://cdn.example.net/clip?sig=QUERY_MARKER%2f+1#FRAGMENT_MARKER",
	fallback_url: "https://cdn.example.net/backup-clip",
	last_frame_url: "https://cdn.example.net/frame?sig=QUERY_MARKER%2f+2#FRAGMENT_MARKER",
	fallback_last_frame_url: "https://cdn.example.net/backup-frame",
};

export async function pairObservation(
	item: Record<string, unknown> = pairFiles,
	expiresAt?: number,
	taskId = task,
) {
	const body = {
		id: taskId,
		object: "generation.task",
		model: "happywan",
		status: "completed",
		expires_at: expiresAt === undefined ? undefined : expiresAt / 1000,
		result: { type: "video", data: [item] },
	};
	const reply = await requestImageJson(async () => Response.json(body), toapisOrigin, "fixture");
	return decodeHappyWanPair(reply, taskId, () => true);
}
