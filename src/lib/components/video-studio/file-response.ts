import { cooldownMessage, fileUnavailableMessage } from "#lib/shared/image-studio/file-edit.ts";
import { labelList } from "#lib/shared/image-studio/references.ts";
import type { VideoComposerRow } from "#lib/shared/media-catalog/queue-row.ts";
import { frameRatio, frameShapeRefusal } from "#lib/shared/video-studio/frame-shape.ts";
import {
	frameLimitMessage,
	type frameUploadGuidance,
} from "#lib/shared/video-studio/poyo-frames.ts";

type VideoFiles = {
	derivedRow: VideoComposerRow | null;
	referenceCount: number;
	usesMp4: boolean;
	localVideo: boolean;
	localReferences: boolean;
	localWav: boolean;
};

type Guidance = {
	frameHints: { poyoUploads: Record<string, ReturnType<typeof frameUploadGuidance>> };
	firstFrameGuidance: ReadonlyMap<
		string,
		{ kling4?: true; shapeLimits: ReadonlyMap<string, readonly [number, number]> }
	>;
	referenceHints: { h3CombinedMediaMessage: string };
};

/** The tiers a row offers, in its order, as a refused frame names them. */
const offeredTiers = (row: VideoComposerRow) => [
	...new Set(
		(row.cells?.offered ?? [])
			.map((cell) => cell.resolution)
			.filter((tier): tier is string => typeof tier === "string"),
	),
];

/**
 * A file-route answer that sent nothing: the Review, its consent and any interrupted request's
 * Retry stay (G8c). `closing` answers before any lookup, so it proves nothing about an earlier
 * request, and shutting down discards the staged copies, so a Queue reviews again after it.
 */
export function frameHold(
	status: number,
	answer: Record<string, unknown> | null,
	queue: boolean,
	retry: boolean,
) {
	if (status === 409 && answer?.error === "cooldown")
		return cooldownMessage(
			answer.until,
			retry ? "Retry" : queue ? "Queue this Review again" : "Review again",
		);
	return status === 503
		? fileUnavailableMessage(answer?.error, retry ? "Retry" : queue ? "Queue" : "Review")
		: null;
}

/** Lowercase names for local slots, by role and position. */
export const localSlotNames = (
	positions: readonly number[],
	{ usesMp4, localVideo, referenceCount, derivedRow, localReferences, localWav }: VideoFiles,
) =>
	usesMp4
		? "source clip"
		: localWav
			? "audio reference"
			: localVideo
				? referenceCount === 1
					? "video reference"
					: labelList(positions, undefined, "video reference")
				: labelList(
						positions,
						{ frames: derivedRow?.frames?.map(({ role }) => role) ?? [] },
						localReferences ? "reference image" : "reference",
					);

/** The current slots to renew and what to show, or null for the shared refusal paths. */
export function frameRefusal(
	status: number,
	answer: Record<string, unknown> | null,
	media: VideoFiles,
	data: Guidance,
): { message: string; positions?: number[] } | null {
	if (!answer || (!media.derivedRow && !media.usesMp4)) return null;
	if (
		status === 409 &&
		answer.error === "stale" &&
		Array.isArray(answer.positions) &&
		answer.positions.length
	) {
		const positions = answer.positions.filter((position): position is number =>
			Number.isSafeInteger(position),
		);
		const frames = localSlotNames(positions, media);
		return {
			positions,
			message: `Siluet is preparing the ${frames} again. Review the request again when ${positions.length === 1 ? "it is" : "they are"} ready.`,
		};
	}
	const message = fileProblem(status, answer, media, data);
	return message ? { message } : null;
}

function fileProblem(
	status: number,
	answer: Record<string, unknown>,
	{ derivedRow, localVideo, localWav, localReferences }: VideoFiles,
	data: Guidance,
) {
	if (!derivedRow || localVideo) {
		if (status === 413) return "The MP4 to upload exceeds 50 MB. Choose a smaller clip.";
		return null;
	}
	if (status === 400 && answer.error === "frame-shape") {
		const { tier, width, height } = answer;
		if (typeof tier !== "string" || typeof width !== "number" || typeof height !== "number")
			return null;
		if (derivedRow.key.provider === "toapis")
			return `The Starting frame is ${width} × ${height} px. Choose a file with an aspect ratio between 2:5 and 5:2.`;
		const { model, operation } = derivedRow.key;
		const guidance = data.firstFrameGuidance.get(model);
		const shape =
			operation === "first-frame-to-video" ||
			(guidance?.kling4 && operation === "first-and-last-frame-to-video")
				? guidance?.shapeLimits.get(tier.toLowerCase())
				: undefined;
		if (guidance?.kling4 && shape) {
			const [p, q] = shape;
			return `At ${tier} Siluet accepts a starting frame between ${q}:${p} and ${p}:${q}. Kling recommends this range. Crop your ${width} × ${height} frame (${frameRatio(width, height)}) to fit.`;
		}
		return frameShapeRefusal(tier, width, height, offeredTiers(derivedRow), shape);
	}
	if (status === 400 && answer.error === "combined-media")
		return data.referenceHints.h3CombinedMediaMessage;
	if (status === 413) {
		if (localWav)
			return "The WAV to upload exceeds 15 MB. Attach a smaller file or turn on metadata removal in Settings.";
		if (localReferences)
			return `Reference image ${answer.position} exceeds Siluet's 10,000,000-byte prepared-file limit. Choose a smaller JPEG or PNG.`;
		return derivedRow.key.provider === "toapis"
			? "The Starting frame exceeds ToAPIs’ 30 MB upload limit. Choose a smaller file."
			: frameLimitMessage(answer, data.frameHints.poyoUploads[derivedRow.key.model]);
	}
	if (status === 400 && typeof answer.reason === "string")
		return "This model does not take local frames yet. Use public links instead.";
	return null;
}
