import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { happyWanDimensions, happyWanFrame } from "../../../../shared/media-catalog/happywan";
import { isPoyoHappyWanPair } from "../../../../shared/media-catalog/poyo-happywan";
import { videoQueueRevision } from "../../../../shared/media-catalog/video-queue";
import { fitsLabelFrame } from "../../../../shared/video-studio/frame-limits";
import { happyWanManual, happyWanStatus } from "../../../providers/poyo/catalog/video/happywan";
import { poyoVideoSubmitUrl } from "../../../providers/poyo/video";
import { toapisVideoSubmitUrl } from "../../../providers/toapis/video";
import {
	contentCredentialsByteLimit,
	happyWanPreviewTrial,
	movieByteLimit,
	videoByteLimit,
} from "../../video-media/limits";
import type { DerivedVideoWording } from "../derived-video/review/common";
import { referenceStatements } from "../derived-video/review/poyo/references";
import { happyWanFraming } from "../derived-video/review/toapis/happywan";
import type { ResolvedVideo } from "../derived-video/rows";
import { generationSettings, inputCounts } from "./happywan-generation-v1";
import { generationV7 } from "./happywan-generation-v7";
import { capture, MiB, qualifiedBudget } from "./original-delivery";
import { currentSharedVersion } from "./shared-video-binding";

// The row pins cover selectable cells. The published pixel sizes live outside
// those rows. Require the complete table even for an Adaptive request.
const dimensionsDigest = "a0a5c3de242561ed1f20efae4da048ecbcae546460d504b7b2f29bf0fd9ef75c";

const { rows, delivery, providerEvidence, primeReferences } = generationV7;
const { preview } = delivery;

function compatiblePreview() {
	const { bounds, displayed, coded } = happyWanPreviewTrial;
	return (
		qualifiedBudget(delivery.capture) &&
		capture.bytes === 512 * MiB &&
		videoByteLimit === preview.bytes &&
		movieByteLimit === preview.movieBytes &&
		contentCredentialsByteLimit === preview.contentCredentialsBytes &&
		bounds.presented === preview.seconds + preview.allowance &&
		bounds.video === preview.videoSamples &&
		bounds.audio(960) === preview.audioSamples960 &&
		isDeepStrictEqual(displayed, preview.displayed) &&
		isDeepStrictEqual(coded, preview.coded)
	);
}

// Verify the actual ordered input fields. Only counts enter the profile. The per-job
// target digest covers every link, its position and role, and the optional prompt.
function mediaInput(resolved: ResolvedVideo) {
	const { provider, frames, references, row } = resolved;
	const poyo = provider === "poyo";
	const { operation, model } = row.key;
	const input: Readonly<Record<string, unknown>> = resolved.input;
	const audio = poyo ? input.reference_audio_urls : input.audio_with_roles;
	if (
		!inputCounts(
			primeReferences,
			provider,
			model,
			operation,
			frames.length,
			references.length,
			audio !== undefined,
		)
	)
		return null;
	const fields: Record<string, unknown> = {};
	if (input.prompt !== undefined || operation === "text-to-video") {
		if (typeof input.prompt !== "string" || !input.prompt.trim()) return null;
		fields.prompt = input.prompt;
	}
	if (frames.length) {
		if (poyo && isPoyoHappyWanPair(row.key) && "last_frame_url" in input) {
			fields.image_urls = [frames[0]];
			fields.last_frame_url = frames[1];
		} else if (poyo) fields.image_urls = frames;
		else
			fields.image_with_roles = frames.map((url, i) => ({
				url,
				role: i === 0 ? "first_frame" : "last_frame",
			}));
	}
	if (references.length) fields[poyo ? "reference_image_urls" : "reference_images"] = references;
	if (audio !== undefined) {
		if (!Array.isArray(audio) || audio.length !== 1) return null;
		const url = poyo ? audio[0] : audio[0]?.url;
		if (typeof url !== "string" || !url) return null;
		if (poyo) fields.reference_audio_urls = [url];
		else fields.audio_with_roles = [{ url, role: "reference_audio" }];
	}
	return { fields, referenceAudio: audio !== undefined };
}
export function sharedVideoReview(resolved: ResolvedVideo, issue = true) {
	const { row, provider, frames, references } = resolved;
	const input: Readonly<Record<string, unknown>> = resolved.input;
	const { model, operation, route } = row.key;
	if (
		(model !== "happywan" && model !== "happywan-prime") ||
		!Object.hasOwn(rows[provider][model], operation) ||
		row.key.provider !== provider
	)
		return null;
	const poyo = provider === "poyo";
	const evidence = providerEvidence[provider];
	if (
		row.contract !== rows[provider][model][operation] ||
		row.save?.seconds !== preview.seconds ||
		createHash("sha256").update(canonicalJson(happyWanDimensions)).digest("hex") !==
			dimensionsDigest ||
		!compatiblePreview()
	)
		return null;
	if (poyo) {
		if (
			route !== "POST /api/generate/submit" ||
			videoQueueRevision !== generationV7.poyoRevision ||
			poyoVideoSubmitUrl !== evidence.submit ||
			new URL(poyoVideoSubmitUrl).origin !== evidence.origin ||
			happyWanManual.sha256 !== evidence.guide ||
			happyWanStatus.sha256 !== evidence.status
		)
			return null;
	} else if (
		route !== "POST /v1/videos/generations" ||
		toapisVideoSubmitUrl !== evidence.submit ||
		new URL(toapisVideoSubmitUrl).origin !== evidence.origin ||
		row.basis !== evidence.guide ||
		row.countNote?.statusGuide !== evidence.status ||
		row.recovery !== "uncorrelated" ||
		!isDeepStrictEqual(row.submitObjects, ["generation.task"]) ||
		row.submitStatuses !== undefined
	)
		return null;
	const media = mediaInput(resolved);
	const settings = generationSettings(provider, model, references.length, input);
	if (!settings || !media || !isDeepStrictEqual(input, { ...media.fields, ...settings }))
		return null;
	const ratio = poyo ? input.aspect_ratio : input.ratio;
	const frame = happyWanFrame({ resolution: input.resolution, ratio });
	if (!frame && ratio !== "adaptive") return null;
	// Only the comparison archive issues legacy jobs, within the old frame limits.
	if (!issue) return frame && fitsLabelFrame(frame) ? undefined : null;
	return {
		issuer: "shared-original",
		version: currentSharedVersion,
		kind: "single-video",
		profile: "happywan-generation-v1",
		operationKey: row.key,
		rowDigest: row.contract,
		evidence,
		settings,
		result: { count: 1, roles: ["video"] },
		frames: frames.length,
		references: references.length,
		referenceAudio: media.referenceAudio,
		correlation: null,
		delivery,
		framing: !frame
			? "The provider chooses the frame based on your inputs and prompt."
			: `${poyo ? "Alibaba Cloud" : "ToAPIs"} lists ${frame.width.toLocaleString("en-US")} × ${frame.height.toLocaleString("en-US")} pixels for this setting.`,
	} as const;
}

export function originalWording(
	written: DerivedVideoWording,
	profile: NonNullable<ReturnType<typeof sharedVideoReview>>,
	resolved: ResolvedVideo,
): DerivedVideoWording {
	const poyo = resolved.provider === "poyo";
	const { row, input } = resolved;
	const fixed = poyo && resolved.input.aspect_ratio !== "adaptive";
	const framing = poyo
		? [
				profile.framing,
				fixed &&
					profile.frames &&
					"Siluet infers that Alibaba’s fixed ratios apply to this Poyo.ai frame request. The frame examples use adaptive.",
				profile.frames && "Siluet sends linked frames without opening them.",
				isPoyoHappyWanPair(row.key) &&
					("last_frame_url" in input
						? "Poyo.ai receives the closing link separately."
						: "Poyo.ai receives both links together."),
				isPoyoHappyWanPair(row.key) && "This choice changes only how the closing link is sent.",
			]
				.filter(Boolean)
				.join(" ")
		: happyWanFraming(row, input, profile.framing);
	return {
		...written,
		framing,
		references:
			poyo && profile.references ? referenceStatements(row, input, true) : written.references,
		save: profile.delivery.notice,
		output:
			profile.operationKey.provider === "toapis"
				? written.output
				: "Expect one MP4 video. The codec and file size are not guaranteed.",
	};
}
