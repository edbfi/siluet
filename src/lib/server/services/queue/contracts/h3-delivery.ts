import { isDeepStrictEqual } from "node:util";
import { h3MaxOperation } from "../../../../shared/media-catalog/registry";
import { videoQueueRevision } from "../../../../shared/media-catalog/video-queue";
import type { VideoRequest } from "../../../../shared/video-studio/request";
import { saveAllowanceSeconds } from "../../../../shared/video-studio/save-profile";
import { reviewManualTerms } from "../../../providers/poyo/review-manuals";
import type { CaptureBudget } from "../../gallery/capture";
import {
	areaLimit,
	contentCredentialsByteLimit,
	edgeLimit,
	movieByteLimit,
	videoByteLimit,
} from "../../video-media/limits";
import { isH3MaxText, poyoVideoContract } from "../contract";
import { videoSelection } from "../video-selection";
import { MiB, originalDelivery, qualifiedBudget, qualifiedRevision } from "./original-delivery";

const manual = "eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646";
const { key } = h3MaxOperation;
const settings = {
	duration: 5,
	resolution: "768p",
	aspect_ratio: "16:9",
	enable_safety_checker: false,
};
const save = { seconds: 15, basis: "provider" };

// Recovery must still recognize the signed v1 wording after the live composer changes.
const reviewedLines = [
	"Selected output · 768p · 16:9",
	"Your balance check confirms account access. H3 Max access for this key is unverified.",
	"Poyo may charge a different amount from the public estimate.",
];

// Keep h3-max-original-v1 fixed even if the shared playback profile changes.
const preview = {
	...save,
	saveAllowanceSeconds: 1,
	bytes: 64 * MiB,
	edgeLimit: 1920,
	areaLimit: 2_073_600,
	movieByteLimit: 4 * MiB,
	contentCredentialsByteLimit: MiB,
};

export function compatibleH3(limits?: CaptureBudget) {
	return (
		qualifiedBudget(limits) &&
		isDeepStrictEqual(preview, {
			...save,
			saveAllowanceSeconds,
			bytes: videoByteLimit,
			edgeLimit,
			areaLimit,
			movieByteLimit,
			contentCredentialsByteLimit,
		})
	);
}

/** parseVideo admits one request and no retries. Only the prompt may vary in this trial. */
export function h3DeliveryContract(input: VideoRequest, limits: CaptureBudget) {
	if (
		input.operation !== h3MaxOperation ||
		!isH3MaxText(key) ||
		videoQueueRevision !== qualifiedRevision ||
		!compatibleH3(limits) ||
		!isDeepStrictEqual(
			[videoSelection(key.operation, settings), ...h3MaxOperation.descriptor.disclosures],
			reviewedLines,
		) ||
		!isDeepStrictEqual(reviewManualTerms(key), [manual]) ||
		!isDeepStrictEqual(input.operation.save, save) ||
		input.frames.length ||
		!isDeepStrictEqual(input.options, settings) ||
		!("input" in input.body) ||
		typeof input.body.input.prompt !== "string" ||
		!isDeepStrictEqual(input.body, {
			model: key.model,
			input: { prompt: input.body.input.prompt, ...settings },
		})
	)
		return;
	return qualifiedH3();
}

export function qualifiedH3() {
	return {
		...poyoVideoContract(key, null, qualifiedRevision),
		manual,
		delivery: originalDelivery(
			"h3-max-original-v1",
			settings,
			preview,
			"5-second 768p video at 16:9",
			`H.264/AAC MP4 up to ${preview.bytes / MiB} MiB, ${preview.edgeLimit} pixels per edge and ${preview.areaLimit} pixels in total. The provider's maximum is ${save.seconds} seconds. Gallery allows that plus ${preview.saveAllowanceSeconds} second for container rounding`,
		),
	};
}

export function h3Disclosures(notice: string) {
	return [...reviewedLines, notice];
}

export function matchesH3Review(seconds: number | null, terms: string | null, notice: string) {
	return seconds === save.seconds && terms === JSON.stringify(h3Disclosures(notice));
}
