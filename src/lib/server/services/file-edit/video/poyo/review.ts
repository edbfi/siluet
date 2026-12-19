import type { StageDescriptor } from "../../../../../shared/image-studio/file-edit";
import { videoRatioFor } from "../../../../../shared/video-studio/derived-video";
import { h3LocalReferenceRisk } from "../../../../../shared/video-studio/h3-local-references";
import { isKling45 } from "../../../../../shared/video-studio/kling45";
import { isPoyoKling4 } from "../../../../providers/poyo/catalog/video/kling4";
import type { StageMode } from "../../../media-staging/stages";
import type { FileScope } from "../../draft-review";
import {
	frameFileLabels,
	framePreview,
	type StagedVideoRequest,
	stagedFrameRefusal,
	startSize,
	withStages,
} from "../../video-frames";
import { referenceFileLabels, referenceFilePreview } from "../../video-references";
import type { ResolvedVideoFile } from "./request";

/** Pending frames defer their shape check and any automatic aspect ratio choice. */
export function renewFrames(
	live: StagedVideoRequest,
	resolved: ResolvedVideoFile,
	tier: string | null,
	modes: readonly (StageMode & { descriptor: StageDescriptor })[],
	pending: FileScope["pending"],
) {
	const { row } = resolved;
	const pendingStart =
		pending && live.slots[0]?.kind === "file" && pending.handles.has(live.slots[0].stage.handle);
	if (pending && live.uploads.length > 1) pending.unresolved.push("upload count");
	const pendingFrame =
		pendingStart && row.frames ? { endingLink: live.slots[1]?.kind === "url" } : undefined;
	if (pending && pendingFrame) pending.unresolved.push("starting frame dimensions");
	if (
		(isPoyoKling4(row.key) || isKling45(row.key)) &&
		live.slots[1]?.kind === "file" &&
		pending?.handles.has(live.slots[1].stage.handle)
	)
		pending.unresolved.push("ending frame dimensions");
	if (
		pendingStart &&
		!pending.ratioChosen &&
		videoRatioFor(row, resolved.options, { width: 1, height: 1 }) !== null
	)
		pending.unresolved.push("aspect ratio");
	const frame = row.frames && !pendingStart ? startSize(live, modes) : undefined;
	const shape = tier ? stagedFrameRefusal(row, tier, live, modes, pending?.handles) : null;
	if (shape) return shape;
	const reviewed = withStages(
		live,
		modes.map(({ descriptor }) => descriptor),
	);
	return { reviewed, frame, pendingFrame };
}

export function frameReviewPreview(
	live: StagedVideoRequest,
	{ row, body }: ResolvedVideoFile,
	modes: readonly StageMode[],
) {
	const roles = (row.frames ?? []).map(({ role }) => role);
	return {
		frames: live.referenceFiles ? [] : frameFileLabels(live, roles),
		preview: live.referenceFiles ? referenceFilePreview(body, live) : framePreview(body, row, live),
		...(live.referenceFiles
			? {
					references: referenceFileLabels(live, modes),
					chargeRisk: h3LocalReferenceRisk,
				}
			: {}),
		uploads: live.uploads.length,
	};
}
