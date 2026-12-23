import { isDeepStrictEqual } from "node:util";
import type { ImageJob } from "../../../db/image-job-store";
import { isTaskId } from "../../../providers/image-job";
import { toapisVideoJobContract } from "../contract";
import { isSharedOriginal, sameContract } from "../review-signature";
import type { VideoTarget } from "../video";
import {
	type CurrentPairProfile,
	currentPairVersion,
	type HappyWanPairProfile,
	matchesHappyWanPair,
} from "./happywan-pair-v3";
import { pairBindingPrefix } from "./shared-video-binding";
import { type SharedAgreement, sealSharedJob, sharedJobShape } from "./shared-video-claim";
import type { Signer } from "./single-claim";

// Offline only. These proofs do not grant any single-video or provider action.
type Sign = Awaited<ReturnType<Signer>>;
type Dispatch = { key: string; target: VideoTarget; proof?: string };
export const pairBinding = (digest: string) => `${pairBindingPrefix}v1:${digest}`;
const binding = new RegExp(`^${pairBindingPrefix}v1:[0-9a-f]{64}$`);
function agrees(job: SharedAgreement, profile: HappyWanPairProfile) {
	return (
		isSharedOriginal(job.id) &&
		!!job.binding &&
		binding.test(job.binding) &&
		matchesHappyWanPair(profile) &&
		job.provider === profile.operationKey.provider &&
		job.model === profile.operationKey.model &&
		job.operation === profile.operationKey.operation &&
		job.business_id === null &&
		job.accepted_unknown === 1 &&
		job.save_seconds === 45 &&
		!!job.video_terms &&
		Number.isSafeInteger(job.created_at) &&
		job.created_at >= 0 &&
		Number.isSafeInteger(job.revision) &&
		job.revision > 0
	);
}

function exactTarget(target: VideoTarget, profile: HappyWanPairProfile) {
	if (target.provider !== "toapis") return false;
	const { prompt, ...settings } = target.body;
	return (
		target.business === null &&
		isDeepStrictEqual(target.objects, ["generation.task"]) &&
		target.statuses === undefined &&
		target.checkTaskPrivacy === undefined &&
		typeof prompt === "string" &&
		prompt.length > 0 &&
		[...prompt].length <= 25_000 &&
		prompt.trim() === prompt &&
		isDeepStrictEqual(settings, profile.settings)
	);
}

function agreement(profile: HappyWanPairProfile, targetDigest: string) {
	const envelope = toapisVideoJobContract(
		profile.operationKey,
		profile.rowDigest,
		profile.evidence.guide,
		"mp4",
		{ uncorrelated: true, submitObjects: ["generation.task"] },
	);
	return { ...JSON.parse(envelope), delivery: profile, inputTags: [], targetDigest };
}

export function issuePairClaim(
	sign: Sign,
	job: SharedAgreement,
	profile: CurrentPairProfile,
	target: VideoTarget,
	key: string,
) {
	if (
		profile.version !== currentPairVersion ||
		!agrees(job, profile) ||
		!key ||
		!exactTarget(target, profile)
	)
		return null;
	const stored = agreement(profile, sign("shared-pair-target-v1", job.id, target));
	const seal = sealSharedJob(sign, job, stored, "shared-pair-claim-v1");
	return {
		contract: JSON.stringify({ ...stored, seal }),
		proof: sign("shared-pair-dispatch-v1", job.id, seal, key, target),
	};
}

// Rebuild the entire envelope, including the mandatory empty input tags.
// Replay is independent of the current catalog and provider credentials.
export function validPairClaim(
	job: ImageJob,
	sign: Sign,
	dispatch?: "replay" | Dispatch,
	purpose: "send" | "receipt" = "send",
) {
	const { id, contract, task_id: task, submission_recorded_at: recorded } = job;
	if (!contract || !sharedJobShape(job)) return false;
	try {
		const { delivery, targetDigest, seal, taskSeal } = JSON.parse(contract);
		if (
			!agrees(job, delivery) ||
			typeof seal !== "string" ||
			typeof targetDigest !== "string" ||
			!/^[a-f0-9]{64}$/.test(targetDigest)
		)
			return false;
		const stored = agreement(delivery, targetDigest);
		if (
			!sameContract(seal, sealSharedJob(sign, job, stored, "shared-pair-claim-v1")) ||
			!sameContract(
				contract,
				JSON.stringify({ ...stored, seal, ...(task !== null && { taskSeal }) }),
			)
		)
			return false;
		if (task !== null)
			return (
				(!dispatch || dispatch === "replay") &&
				isTaskId(task) &&
				["waiting", "running", "completed", "failed"].includes(job.state) &&
				recorded !== null &&
				Number.isSafeInteger(recorded) &&
				recorded >= job.created_at &&
				typeof taskSeal === "string" &&
				sameContract(taskSeal, sign("shared-pair-task-v1", seal, task, recorded))
			);
		if (!["submitting", "rejected", "unknown"].includes(job.state)) return false;
		if (job.state === "submitting" && recorded !== null) return false;
		if (!dispatch || dispatch === "replay") return true;
		return (
			// A started handoff can finish under its original terms. Never start one on an old row.
			(delivery.version === currentPairVersion || purpose === "receipt") &&
			job.state === "submitting" &&
			typeof dispatch.proof === "string" &&
			exactTarget(dispatch.target, delivery) &&
			sameContract(targetDigest, sign("shared-pair-target-v1", id, dispatch.target)) &&
			sameContract(
				dispatch.proof,
				sign("shared-pair-dispatch-v1", id, seal, dispatch.key, dispatch.target),
			)
		);
	} catch {
		return false;
	}
}

export function acknowledgePair(job: ImageJob, sign: Sign, task: string, recorded: number) {
	if (
		!job.contract ||
		job.state !== "submitting" ||
		job.task_id !== null ||
		job.submission_recorded_at !== null ||
		!isTaskId(task) ||
		!Number.isSafeInteger(recorded) ||
		recorded < job.created_at ||
		!validPairClaim(job, sign)
	)
		return null;
	const stored = JSON.parse(job.contract);
	return JSON.stringify({
		...stored,
		taskSeal: sign("shared-pair-task-v1", stored.seal, task, recorded),
	});
}
