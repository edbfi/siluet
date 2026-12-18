import { isDeepStrictEqual } from "node:util";
import type { ImageJob } from "../../../db/image-job-store";
import { isTaskId } from "../../../providers/image-job";
import { isSharedOriginal, sameContract } from "../review-signature";
import type { VideoTarget } from "../video";
import { issuedHappyWanGeneration, type sharedVideoReview } from "./shared-video-review";
import type { Signer } from "./single-claim";

type Sign = Awaited<ReturnType<Signer>>;
type Profile = NonNullable<ReturnType<typeof sharedVideoReview>>;
type Agreement = Pick<
	ImageJob,
	| "id"
	| "revision"
	| "quote"
	| "video_terms"
	| "created_at"
	| "save_seconds"
	| "accepted_unknown"
	| "binding"
	| "model"
	| "operation"
	| "provider"
	| "business_id"
>;

export const sharedSingleBinding = (digest: string) => `original-shared-single-v1:${digest}`;

function sealJob(sign: Sign, job: Agreement, contract: object) {
	return sign(
		"shared-single-video-claim-v1",
		job.id,
		job.revision,
		job.binding,
		job.provider,
		job.model,
		job.operation,
		job.business_id,
		job.quote,
		job.accepted_unknown,
		job.video_terms,
		job.save_seconds,
		job.created_at,
		contract,
	);
}

export function sharedDispatchProof(
	sign: Sign,
	id: string,
	seal: string,
	key: string,
	target: VideoTarget,
) {
	return sign("shared-single-video-dispatch-v1", id, seal, key, target);
}

export function issueSharedClaim(
	sign: Sign,
	job: Agreement,
	envelope: string,
	profile: Profile,
	target: VideoTarget,
	key: string,
) {
	const contract = {
		...JSON.parse(envelope),
		delivery: profile,
		targetDigest: sign("shared-single-video-target-v1", job.id, target),
	};
	const seal = sealJob(sign, job, contract);
	return {
		contract: JSON.stringify({ ...contract, seal }),
		proof: sharedDispatchProof(sign, job.id, seal, key, target),
	};
}

const readers = {
	"shared-original": {
		1: { "single-video": issuedHappyWanGeneration, set: null, layer: null },
	},
} as const;

// Only issued terms are read here. An acknowledged claim never needs current catalog or pricing.
export function validSharedClaim(
	job: ImageJob,
	sign: Sign,
	dispatch?: { key: string; target: VideoTarget; proof?: string },
) {
	const { id, binding, contract, task_id: task, submission_recorded_at: recorded } = job;
	if (
		!isSharedOriginal(id) ||
		!binding ||
		!/^original-shared-single-v1:[0-9a-f]{64}$/.test(binding) ||
		!contract ||
		job.batch_id !== null ||
		job.slot !== null ||
		job.attempt !== null ||
		job.business_id !== null ||
		job.file_phase !== null ||
		job.file_references !== null ||
		job.file_owner !== null ||
		job.file_stop !== null ||
		job.file_stop_slot !== null ||
		job.file_other_slot !== null ||
		job.uncertain_from !== null ||
		job.uncertain_until !== null ||
		job.retry_state !== null ||
		job.transient_failure !== null ||
		job.save_seconds !== 45 ||
		!job.video_terms ||
		!Number.isSafeInteger(job.created_at) ||
		job.created_at < 0 ||
		(job.accepted_unknown !== 0 && job.accepted_unknown !== 1)
	)
		return false;
	try {
		const { seal, taskSeal, ...stored } = JSON.parse(contract);
		const profile = stored.delivery;
		if (
			profile?.issuer !== "shared-original" ||
			profile.version !== 1 ||
			profile.kind !== "single-video"
		)
			return false;
		const read = readers["shared-original"][1]["single-video"];
		if (
			!read(profile, job) ||
			!isDeepStrictEqual(profile.operationKey, stored.operationKey) ||
			stored.rowDigest !== profile.rowDigest ||
			stored.v !== 1 ||
			typeof seal !== "string" ||
			!sameContract(seal, sealJob(sign, job, stored))
		)
			return false;
		if (task === null) {
			if (!["submitting", "rejected", "unknown"].includes(job.state) || taskSeal !== undefined)
				return false;
		} else if (
			!isTaskId(task) ||
			!["waiting", "running", "completed", "failed"].includes(job.state) ||
			recorded === null ||
			!Number.isSafeInteger(recorded) ||
			recorded < job.created_at ||
			!sameContract(taskSeal, sign("shared-single-video-task-v1", seal, task, recorded))
		)
			return false;
		if (
			!sameContract(
				contract,
				JSON.stringify({ ...stored, seal, ...(task !== null && { taskSeal }) }),
			)
		)
			return false;
		if (!dispatch) return true;
		return (
			task === null &&
			recorded === null &&
			job.state === "submitting" &&
			!!dispatch.proof &&
			dispatch.target.provider === job.provider &&
			sameContract(
				stored.targetDigest,
				sign("shared-single-video-target-v1", id, dispatch.target),
			) &&
			sameContract(
				dispatch.proof,
				sharedDispatchProof(sign, id, seal, dispatch.key, dispatch.target),
			)
		);
	} catch {
		return false;
	}
}
