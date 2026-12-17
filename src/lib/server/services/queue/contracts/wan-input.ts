import { isWan26Generation, wanMediaAddress } from "../../../../shared/media-catalog/toapis-wan26";
import type { ImageJob } from "../../../db/image-job-store";
import { isTaskId } from "../../../providers/image-job";
import { matchesWanStatusContract, toapisVideoJobContract } from "../contract";
import { reviewIdV4, type reviewSigner, wanId } from "../review-signature";
import { distinctFrameOutput, type frameInputProof } from "./frame-input";

type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type Job = Pick<ImageJob, "id" | "provider" | "model" | "operation" | "contract" | "binding">;
type Guard = { distinctOutput: ((value: unknown) => boolean) | undefined };
const held: Guard = { distinctOutput: undefined };
const oldText = new Set([
	"fdaa52a3ee0974da6e04dd9ba07206f7a1af8df150228383bdffed197c932071",
	"ffe2fa192f4fe98c3fc3985129892ee9006668d4b924d3c3763c627a5a639295",
]);
const oldFrame = "ab0427f3a584028a55da337220a30b135778d0d3d8771f4253b6a5e74d3177db";
const oldGuide = "a8a3e900f582e23b42b687a8b9fc5a61a35d16dc71e39c80cc6f4080819f90c9";
const proof = /^wan1\.([0-9a-f]{64})\.(-|[0-9a-f]{64})\.(-|[0-9a-f]{64})\.([0-9a-f]{64})$/;

function tag(sign: Sign, id: string, url: URL) {
	return sign("wan-media-v1", id, wanMediaAddress(url));
}

// Per-job tags must not change the contract shared by identical batch members.
// The contract includes the exact operation, descriptor and presence of each role.
function seal(
	sign: Sign,
	id: string,
	contract: string,
	accepted: string,
	image: string,
	audio: string,
) {
	return sign("wan-input-v1", id, contract, accepted, ["image", image], ["audio", audio]);
}

export function wanBinding(
	sign: Sign,
	id: string,
	contract: string,
	accepted: string,
	image?: string,
	audio?: string,
) {
	const imageTag = image ? tag(sign, id, new URL(image)) : "-";
	const audioTag = audio ? tag(sign, id, new URL(audio)) : "-";
	return [
		"wan1",
		accepted,
		imageTag,
		audioTag,
		seal(sign, id, contract, accepted, imageTag, audioTag),
	].join(".");
}

// Keep the read profile independent of the two delivery proof fields. Only new
// Wan jobs have these structured Review terms. Never infer a mode from UI copy.
const statusVersion = "toapis-wan26-uncorrelated-v1";

export function wanTerms(
	statements: string[],
	operation: string,
	revision: number,
	audio: boolean,
) {
	return { statements, wanStatus: { version: statusVersion, operation, revision, audio } };
}

export function wanStatusProfile(job: ImageJob) {
	if (
		job.provider !== "toapis" ||
		job.model !== "wan2.6" ||
		!wanId.test(job.id) ||
		job.submission_recorded_at == null ||
		!isTaskId(job.task_id) ||
		job.business_id !== null ||
		!job.video_terms
	)
		return;
	try {
		const status = JSON.parse(job.video_terms)?.wanStatus;
		if (
			status?.version !== statusVersion ||
			status.revision !== job.revision ||
			status.operation !== job.operation ||
			typeof status.audio !== "boolean"
		)
			return;
		if (job.operation === "first-frame-to-video") return "media";
		if (job.operation === "text-to-video") return status.audio ? "media" : "text";
	} catch {
		return;
	}
}

// A recognizable but unsupported contract may require a newer reader. Never bypass it.
export function wanStatusOnly(job: ImageJob) {
	if (job.model !== "wan2.6") return;
	const { contract } = job;
	if (contract === null) return wanStatusProfile(job);
	let stored: unknown;
	try {
		stored = JSON.parse(contract);
	} catch {
		return wanStatusProfile(job);
	}
	if (
		stored === null ||
		stored === "" ||
		(typeof stored === "object" && Object.keys(stored).length === 0) ||
		matchesWanStatusContract(stored, job)
	)
		return wanStatusProfile(job);
}

// Only used after verifying the signed request. Replay cannot authorize another transfer.
export function wanAccepted(binding: string) {
	return proof.exec(binding)?.[1];
}

// An unusable proof holds media only. Tracking and settlement use the task contract independently.
export function wanDelivery(job: Job, sign: Sign | undefined): Guard | undefined {
	const { id, provider, model, operation, contract, binding } = job;
	const route = "POST /v1/videos/generations";
	if (!isWan26Generation({ provider, model, operation, route }))
		return wanId.test(id) || binding?.startsWith("wan1.") ? held : undefined;
	if (!contract || !binding) return held;
	let stored: {
		operationKey: Parameters<typeof toapisVideoJobContract>[0];
		rowDigest: string;
		wanInputs?: { v: number; audio: boolean };
		imageInput?: ReturnType<typeof frameInputProof>;
	};
	try {
		stored = JSON.parse(contract);
	} catch {
		return held;
	}
	const key = stored?.operationKey;
	if (!isWan26Generation(key) || key.operation !== operation) return held;
	const frame = operation === "first-frame-to-video";
	if (reviewIdV4.test(id)) {
		// Earlier text jobs carried no input. Only the exact historic contracts qualify.
		if (
			!/^[a-f0-9]{64}$/.test(binding) ||
			!(frame ? stored.rowDigest === oldFrame : oldText.has(stored.rowDigest)) ||
			contract !==
				toapisVideoJobContract(key, stored.rowDigest, oldGuide, undefined, {
					uncorrelated: true,
					submitObjects: ["video", "generation.task"],
					containerChecked: true,
					...(frame && { imageInput: stored.imageInput }),
				})
		)
			return held;
		return frame
			? { distinctOutput: distinctFrameOutput(sign, id, key, stored.imageInput) }
			: undefined;
	}
	const match = proof.exec(binding);
	if (!sign || !wanId.test(id) || !match || stored.wanInputs?.v !== 1) return held;
	const [, accepted, image, audio, signature] = match;
	if (
		frame !== (image !== "-") ||
		stored.wanInputs.audio !== (audio !== "-") ||
		signature !== seal(sign, id, contract, accepted, image, audio)
	)
		return held;
	return {
		distinctOutput(value) {
			const url = typeof value === "string" && URL.parse(value);
			if (!url) return false;
			const output = tag(sign, id, url);
			return output !== image && output !== audio;
		},
	};
}
