import { isDeepStrictEqual } from "node:util";
import { wanMediaAddress } from "../../../../shared/media-catalog/toapis-wan26";
import type { ImageJob } from "../../../db/image-job-store";
import { isTaskId } from "../../../providers/image-job";
import { isSharedOriginal, sameContract } from "../review-signature";
import type { VideoTarget } from "../video";
import { hasPairOutcome } from "./contract-marker";
import { generationV1, matchesGeneration } from "./happywan-generation-v1";
import { generationV2 } from "./happywan-generation-v2";
import { generationV3 } from "./happywan-generation-v3";
import { generationV4 } from "./happywan-generation-v4";
import { generationV5 } from "./happywan-generation-v5";
import { generationV7 } from "./happywan-generation-v7";
import { generationV8 } from "./happywan-generation-v8";
import {
	matchesSeedanceGeneration,
	seedanceEnvelope,
	type seedanceProfile,
	seedanceRevision,
	seedanceStamp,
} from "./seedance-generation-v6";
import { activeSeedanceStamp, checkBuildStamp, sharedVersion } from "./shared-video-binding";
import type { sharedVideoReview } from "./shared-video-review";
import type { Signer } from "./single-claim";

type Sign = Awaited<ReturnType<Signer>>;
type Profile =
	NonNullable<ReturnType<typeof sharedVideoReview>> | ReturnType<typeof seedanceProfile>;
export type SharedAgreement = Pick<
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

export function standaloneSharedJob(job: ImageJob) {
	return !(
		job.batch_id !== null ||
		job.slot !== null ||
		job.attempt !== null ||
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
		!job.video_terms ||
		!Number.isSafeInteger(job.created_at) ||
		job.created_at < 0 ||
		(job.accepted_unknown !== 0 && job.accepted_unknown !== 1)
	);
}

export function sharedJobShape(job: ImageJob, seconds: 45 | 10 = 45) {
	return job.business_id === null && job.save_seconds === seconds && standaloneSharedJob(job);
}

export function sealSharedJob(
	sign: Sign,
	job: SharedAgreement,
	contract: object,
	domain: "shared-single-video-claim-v1" | "shared-pair-claim-v1",
) {
	return sign(
		domain,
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

function inputTag(sign: Sign, id: string, url: URL) {
	return sign("shared-single-video-input-v1", id, wanMediaAddress(url));
}

// Review has verified the exact wire fields. Keep repeated positions, with
// reference audio last. The job seal authenticates the order and role counts.
function inputTags(sign: Sign, id: string, target: VideoTarget) {
	const fields =
		target.provider === "poyo"
			? [
					target.body.input.image_urls,
					target.body.input.last_frame_url === undefined
						? undefined
						: [target.body.input.last_frame_url],
					target.body.input.reference_image_urls,
					target.body.input.reference_audio_urls,
				]
			: [target.body.image_with_roles, target.body.reference_images, target.body.audio_with_roles];
	const tags: string[] = [];
	for (const values of fields) {
		if (values === undefined) continue;
		if (!Array.isArray(values)) throw Error("Invalid shared video inputs.");
		for (const value of values) {
			const link = typeof value === "string" ? value : value?.url;
			const url = typeof link === "string" && URL.parse(link);
			if (!url) throw Error("Invalid shared video input.");
			tags.push(inputTag(sign, id, url));
		}
	}
	return tags;
}

function seedanceTarget(
	target: VideoTarget,
	model: string,
	profile: ReturnType<typeof seedanceProfile>,
) {
	if (target.provider !== "poyo") return false;
	const prompt = target.body.input.prompt;
	return (
		typeof prompt === "string" &&
		!!prompt.trim() &&
		isDeepStrictEqual(target, {
			provider: "poyo",
			body: { model, input: { prompt: prompt.trim(), ...profile.settings } },
		})
	);
}

export function issueSharedClaim(
	sign: Sign,
	job: SharedAgreement,
	envelope: string,
	profile: Profile,
	target: VideoTarget,
	key: string,
	candidateStamp?: string,
) {
	const base = JSON.parse(envelope);
	if (profile.version === 6) {
		if (
			!seedanceStamp(candidateStamp) ||
			!isDeepStrictEqual(base, seedanceEnvelope) ||
			!matchesSeedanceGeneration(profile, job) ||
			!seedanceTarget(target, job.model, profile)
		)
			return null;
	} else if (candidateStamp !== undefined) return null;
	const contract = {
		...base,
		...(profile.version === 6 && { candidateStamp }),
		delivery: profile,
		inputTags: inputTags(sign, job.id, target),
		targetDigest: sign("shared-single-video-target-v1", job.id, target),
	};
	const seal = sealSharedJob(sign, job, contract, "shared-single-video-claim-v1");
	return {
		contract: JSON.stringify({ ...contract, seal }),
		// Only the build named in a trial's claim may send it.
		proof:
			profile.version === 6 && candidateStamp !== activeSeedanceStamp
				? undefined
				: sharedDispatchProof(sign, job.id, seal, key, target),
	};
}

const readers = {
	"shared-original": {
		1: { "single-video": generationV1, set: null, layer: null },
		2: { "single-video": generationV2, set: null, layer: null },
		3: { "single-video": generationV3, set: null, layer: null },
		4: { "single-video": generationV4, set: null, layer: null },
		5: { "single-video": generationV5, set: null, layer: null },
		6: { "single-video": seedanceEnvelope, set: null, layer: null },
		7: { "single-video": generationV7, set: null, layer: null },
		8: { "single-video": generationV8, set: null, layer: null },
	},
} as const;

// Only v6 distinguishes task, wallet and receipt permissions.
type Use =
	"replay" | "task" | "wallet" | "receipt" | { key: string; target: VideoTarget; proof?: string };
export function sharedClaims(stamp: string | null) {
	checkBuildStamp(stamp);
	return (job: ImageJob, sign: Sign, use: Use = "task") => verifySharedClaim(job, sign, use, stamp);
}

export const validSharedClaim = sharedClaims(activeSeedanceStamp);

// A recorded local interruption also looks like a rejection. For wallet reads,
// sameStatusJob binds skipped and rejection to the same snapshot.
function permitsSeedanceUse(job: ImageJob, use: Use, profile: ReturnType<typeof seedanceProfile>) {
	if (job.skipped !== null) return false;
	if (job.task_id !== null) return (use === "task" || use === "wallet") && job.rejection === null;
	if (use === "wallet") {
		const at = job.submission_recorded_at;
		return (
			job.state === "rejected" &&
			at !== null &&
			Number.isSafeInteger(at) &&
			at >= job.created_at &&
			job.rejection !== null &&
			["validation", "filtering", "authorization", "quota", "permission"].includes(job.rejection)
		);
	}
	if (job.rejection !== null || job.state !== "submitting") return false;
	return (
		use === "receipt" ||
		(typeof use === "object" && !!use.key && seedanceTarget(use.target, job.model, profile))
	);
}

// Only issued terms are read here. An acknowledged claim never needs current catalog or pricing.
function verifySharedClaim(job: ImageJob, sign: Sign, use: Use, stamp: string | null) {
	const { id, binding, contract, task_id: task, submission_recorded_at: recorded } = job;
	const version = sharedVersion(binding);
	if (
		!isSharedOriginal(id) ||
		!version ||
		(version === 1 && use !== "replay") ||
		!contract ||
		hasPairOutcome(job.save_outcome) ||
		!sharedJobShape(job, version === 6 ? 10 : 45)
	)
		return false;
	try {
		const { seal, taskSeal, ...stored } = JSON.parse(contract);
		const profile = stored.delivery;
		if (
			profile?.issuer !== "shared-original" ||
			profile.version !== version ||
			profile.kind !== "single-video"
		)
			return false;
		const single = readers["shared-original"];
		if (version === 6) {
			if (
				!seedanceStamp(stored.candidateStamp) ||
				(use !== "replay" &&
					(stamp !== stored.candidateStamp || !permitsSeedanceUse(job, use, profile))) ||
				(job.state === "submitting" && recorded !== null) ||
				!isDeepStrictEqual(stored, {
					...single[6]["single-video"],
					revision: seedanceRevision(stored.revision),
					candidateStamp: stored.candidateStamp,
					delivery: profile,
					inputTags: [],
					targetDigest: stored.targetDigest,
				}) ||
				typeof stored.targetDigest !== "string" ||
				!/^[0-9a-f]{64}$/.test(stored.targetDigest) ||
				!matchesSeedanceGeneration(profile, job)
			)
				return false;
		} else {
			const pins = single[version]["single-video"];
			const revision =
				job.provider === "poyo" ? pins.poyoRevision : pins.providerEvidence.toapis.guide;
			if (stored.revision !== revision || !matchesGeneration(profile, job, pins)) return false;
		}
		if (
			!isDeepStrictEqual(profile.operationKey, stored.operationKey) ||
			stored.rowDigest !== profile.rowDigest ||
			stored.v !== 1 ||
			typeof seal !== "string" ||
			!sameContract(seal, sealSharedJob(sign, job, stored, "shared-single-video-claim-v1"))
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
		// An intact earlier trial can return its job ID locally. Missing input
		// tags never authorize a provider request, link or transfer.
		if (version === 1 && !Object.hasOwn(stored, "inputTags")) return true;
		if (
			!Array.isArray(stored.inputTags) ||
			stored.inputTags.length !==
				profile.frames + profile.references + Number(profile.referenceAudio) ||
			!stored.inputTags.every(
				(tag: unknown) => typeof tag === "string" && /^[0-9a-f]{64}$/.test(tag),
			)
		)
			return false;
		if (typeof use === "string") return true;
		return (
			task === null &&
			recorded === null &&
			job.state === "submitting" &&
			!!use.proof &&
			use.target.provider === job.provider &&
			isDeepStrictEqual(stored.inputTags, inputTags(sign, id, use.target)) &&
			sameContract(stored.targetDigest, sign("shared-single-video-target-v1", id, use.target)) &&
			sameContract(use.proof, sharedDispatchProof(sign, id, seal, use.key, use.target))
		);
	} catch {
		return false;
	}
}

// Recheck the sealed claim and acknowledged task even when the Jobs link's own
// encryption key is intact. Never treat missing proof as a text-only request.
export function sharedDistinctOutput(job: ImageJob, sign: Sign | undefined) {
	if (!sign || !job.task_id || !job.contract || !validSharedClaim(job, sign)) return;
	const tags = new Set<string>(JSON.parse(job.contract).inputTags);
	return (value: unknown) => {
		const url = typeof value === "string" && URL.parse(value);
		return !!url && !tags.has(inputTag(sign, job.id, url));
	};
}
