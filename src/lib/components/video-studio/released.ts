import type { QueueKey } from "#lib/shared/media-catalog/queue-row.ts";
import {
	type flashEditOperation,
	releasedVideoOperations,
} from "#lib/shared/media-catalog/registry.ts";
import {
	duplicateFrames,
	type FrameRole,
	frameUrlProblem,
} from "#lib/shared/video-studio/keyframes.ts";
import { promptEnvelope } from "#lib/shared/video-studio/prompt-limit.ts";
import {
	seedanceDuration,
	seedanceResolutions,
	videoDefaults,
	videoRatios,
} from "#lib/shared/video-studio/seedance.ts";

export type Operation = (typeof releasedVideoOperations)[number] | typeof flashEditOperation;

// A model's first operation is its plain generation, so a model switch starts there.
export const findOperation = (model: string, operation?: string, provider?: QueueKey["provider"]) =>
	releasedVideoOperations.find(
		({ key }) =>
			key.model === model &&
			(!operation || key.operation === operation) &&
			(!provider || key.provider === provider),
	);

export const frameRoles = (operation: Operation): readonly FrameRole[] =>
	"roles" in operation ? operation.roles : [];

const range = (min: number, max: number) =>
	Array.from({ length: max - min + 1 }, (_, index) => min + index);

// A Poyo descriptor lists its reviewed inputs. Seedance keeps its own controls and audio.
export function controls(operation: Operation) {
	if (!("descriptor" in operation))
		return {
			durations: range(seedanceDuration.minimum, seedanceDuration.maximum),
			resolutions: [...seedanceResolutions] as string[],
			ratios: [...videoRatios] as string[],
			defaults: videoDefaults as Record<string, string | number | boolean>,
			audio: true,
			prompt: promptEnvelope,
			cells: undefined,
		};
	const { duration, resolution, aspect_ratio } = operation.descriptor.fields;
	return {
		durations: range(duration.min, duration.max),
		resolutions: [...resolution.values] as string[],
		ratios: [...aspect_ratio.values] as string[],
		defaults: operation.descriptor.defaults as Record<string, string | number | boolean>,
		audio: false,
		// Poyo.ai's documented prompt limit, and the frame cells the descriptor holds.
		prompt: operation.descriptor.prompt ?? promptEnvelope,
		cells: operation.descriptor.cells,
	};
}

export const noFrames = (): Record<FrameRole, string> => ({
	first_frame: "",
	last_frame: "",
	reference_video: "",
});

export function frameProblems(
	roles: readonly FrameRole[],
	frames: Record<FrameRole, string>,
	usesMp4: boolean,
) {
	const errors: Partial<Record<FrameRole, string>> = {};
	for (const role of roles) {
		if (role === "reference_video" && usesMp4) continue;
		const problem = frameUrlProblem(role, frames[role]);
		if (problem) errors[role] = problem;
	}
	if (
		roles.length === 2 &&
		!errors.first_frame &&
		!errors.last_frame &&
		frames.first_frame.trim() === frames.last_frame.trim()
	)
		errors.last_frame = duplicateFrames;
	return errors;
}

/** A model switch keeps choices the new model offers and resets the rest. */
export function switchDraft(target: Operation, draft: typeof videoDefaults) {
	const next = controls(target);
	return {
		prompt: draft.prompt,
		aspect_ratio: next.ratios.includes(draft.aspect_ratio)
			? draft.aspect_ratio
			: String(next.defaults.aspect_ratio),
		duration: next.durations.includes(draft.duration)
			? draft.duration
			: Number(next.defaults.duration),
		resolution: next.resolutions.includes(draft.resolution)
			? draft.resolution
			: String(next.defaults.resolution),
		generate_audio: videoDefaults.generate_audio,
	};
}
