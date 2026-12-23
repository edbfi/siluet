import { isDeepStrictEqual } from "node:util";
import type { ImageJob } from "../../../db/image-job-store";
import { isRecord } from "../../../providers/connection-check";
import { isTaskId } from "../../../providers/image-job";
import { toapisVideoJobContract } from "../contract";
import { isSharedOriginal, sameContract } from "../review-signature";
import { pairDeliveryV1 } from "./happywan-pair-v1";
import type { Sign } from "./sealed-input";
import { pairBindingPrefix } from "./shared-video-binding";
import { type SharedAgreement, sealSharedJob, standaloneSharedJob } from "./shared-video-claim";

// Issued profiles are independent of the current inventory, limits and active pair issuer.
// Each evidence digest covers its single row, generation record and six extra guides.
const pinsV4 = {
	"seedance-2-fast": {
		rowDigest: "a29f110da67e67b0d2a1e2a0151af0d548092ae2c25af06deb0850e8bd51f82a",
		evidence: "6ba6c2e4664af14efdd5b02842101831571ae8273d4b38dec9b1739e06c15257",
	},
	"seedance-2-mini": {
		rowDigest: "954663123a95cc335edd8854fb1a0a5c37742087db542a2de086ab92a7338d39",
		evidence: "079e4770664d2ba0ec21f9817382608ead96e9bb10ba429746e26635a5a0a988",
	},
};
// Only the Fast descriptor changed. Fixed settings and delivery limits remain unchanged.
const fastV5 = {
	rowDigest: "82e9946f671b2c9a69d6590759596ff23a3eefba973f41f7aa4baaf800a570a0",
	evidence: "fcd43f820a454abaa25963511baa07e2c332a023703458d681021a8cf8230dee",
};
const guide = "8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950";
const binding = new RegExp(`^${pairBindingPrefix}v1:[0-9a-f]{64}$`);
const MiB = 1024 * 1024;
const video = Object.freeze({
	version: "seedance-2-avc-sdr-v1",
	seconds: 15,
	allowance: 1,
	bytes: 64 * MiB,
	movieBytes: 4 * MiB,
	contentCredentialsBytes: MiB,
	displayed: Object.freeze({ edge: 1920, area: 2_073_600 }),
	videoSamples: 960,
	audioSamples960: 817,
});
export const pairQuote = Object.freeze({
	status: "unknown",
	reason: "unsupported-input",
	maxAttempts: 1,
} as const);

function profileFor(id: string, settings: unknown, storedVersion?: 4 | 5) {
	if (!isSharedOriginal(id) || !isRecord(settings)) return null;
	const {
		model,
		duration,
		resolution,
		aspect_ratio,
		generate_audio,
		seed,
		watermark,
		tools,
		...fixed
	} = settings;
	const version = storedVersion ?? (model === "seedance-2-fast" ? 5 : 4);
	if (
		(model !== "seedance-2-fast" && model !== "seedance-2-mini") ||
		(version === 5 && model !== "seedance-2-fast") ||
		typeof duration !== "number" ||
		!Number.isInteger(duration) ||
		duration < 4 ||
		duration > 15 ||
		(resolution !== "480p" && resolution !== "720p") ||
		typeof aspect_ratio !== "string" ||
		!["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"].includes(aspect_ratio) ||
		typeof generate_audio !== "boolean" ||
		("seed" in settings &&
			(typeof seed !== "number" || !Number.isInteger(seed) || seed < -1 || seed > 4_294_967_295)) ||
		("watermark" in settings && typeof watermark !== "boolean") ||
		("tools" in settings && !isDeepStrictEqual(tools, [{ type: "web_search" }])) ||
		!isDeepStrictEqual(fixed, { disable_nsfw: false, return_last_frame: true })
	)
		return null;
	return {
		issuer: "shared-original",
		kind: "video-and-last-frame",
		version,
		operationKey: {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		},
		...(version === 4 ? pinsV4[model] : fastV5),
		correlation: `siluet-${id}`,
		settings: structuredClone(settings),
		inputs: { frames: 0, images: 0, videos: 0, audio: 0 },
		result: { count: 1, roles: ["video", "last-frame"] },
		delivery: { ...pairDeliveryV1(), video },
	} as const;
}

// A fresh Review can never request Fast v4. Only authenticated replay selects a stored version.
export function seedancePairProfile(id: string, settings: unknown) {
	return profileFor(id, settings);
}

type Profile = NonNullable<ReturnType<typeof seedancePairProfile>>;

export function seedancePairEnvelope(profile: Profile, targetDigest: string) {
	const envelope = toapisVideoJobContract(
		profile.operationKey,
		profile.rowDigest,
		guide,
		undefined,
		{ submitObjects: ["generation.task"] },
	);
	return { ...JSON.parse(envelope), delivery: profile, inputTags: [], targetDigest };
}

// Authenticate the agreement and any attached task. Only replay accepts a retired profile.
export function validSeedancePairAgreement(
	job: SharedAgreement &
		Pick<ImageJob, "contract"> &
		Partial<Pick<ImageJob, "task_id" | "submission_recorded_at">>,
	sign: Sign,
	purpose: "replay" | "handoff" = "replay",
) {
	if (
		!job.contract ||
		!job.binding ||
		!binding.test(job.binding) ||
		job.revision <= 0 ||
		!Number.isSafeInteger(job.revision) ||
		job.created_at < 0 ||
		!Number.isSafeInteger(job.created_at) ||
		job.accepted_unknown !== 1 ||
		!job.video_terms ||
		job.quote !== JSON.stringify(pairQuote)
	)
		return false;
	try {
		const { delivery, targetDigest } = JSON.parse(job.contract);
		if (delivery.version !== 4 && delivery.version !== 5) return false;
		const profile = profileFor(
			job.id,
			delivery.settings,
			purpose === "replay" ? delivery.version : undefined,
		);
		if (
			!profile ||
			job.model !== profile.operationKey.model ||
			job.provider !== profile.operationKey.provider ||
			job.operation !== profile.operationKey.operation ||
			job.business_id !== profile.correlation ||
			job.save_seconds !== profile.delivery.video.seconds ||
			typeof targetDigest !== "string" ||
			!/^[a-f0-9]{64}$/.test(targetDigest)
		)
			return false;
		const stored = seedancePairEnvelope(profile, targetDigest);
		const seal = sealSharedJob(sign, job, stored, "shared-pair-claim-v1");
		const { task_id: task, submission_recorded_at: recorded } = job;
		if (task == null) return sameContract(job.contract, JSON.stringify({ ...stored, seal }));
		if (
			!isTaskId(task) ||
			recorded == null ||
			!Number.isSafeInteger(recorded) ||
			recorded < job.created_at
		)
			return false;
		const taskSeal = sign("shared-pair-task-v1", seal, task, recorded);
		return sameContract(job.contract, JSON.stringify({ ...stored, seal, taskSeal }));
	} catch {
		return false;
	}
}

/** Recovery can mark a live send unknown. Only its receipt may finish it. */
export function pendingSeedancePair(
	job: ImageJob,
	sign: Sign,
	purpose: "handoff" | "receipt" = "handoff",
) {
	return (
		(job.state === "submitting" || (purpose === "receipt" && job.state === "unknown")) &&
		job.task_id === null &&
		job.submission_recorded_at === null &&
		job.rejection === null &&
		job.skipped === null &&
		job.throttle === 0 &&
		job.retry_at === null &&
		standaloneSharedJob(job) &&
		validSeedancePairAgreement(job, sign, "handoff")
	);
}

/** Both a receipt and a matching lookup bind an authenticated, unattached claim once. */
export function seedanceTaskContract(contract: string, sign: Sign, task: string, recorded: number) {
	const stored = JSON.parse(contract);
	const taskSeal = sign("shared-pair-task-v1", stored.seal, task, recorded);
	return JSON.stringify({ ...stored, taskSeal });
}
