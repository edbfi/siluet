import { isH3LocalReference } from "../../../../../shared/video-studio/h3-local-references";
import { fieldSnapshot } from "../../../prompts/snapshot";
import { videoJobContract } from "../../../queue/contract";
import { type DerivedVideoRows, resolveDerivedVideo } from "../../../queue/derived-video";
import type { FileIntent } from "../../draft-review";
import {
	frameSend,
	placeholderRequest,
	type StagedVideoRequest,
	sharedFrames,
} from "../../video-frames";
import { referenceFileSend, referencePlaceholderRequest } from "../../video-references";

export type ResolvedVideoFile = NonNullable<ReturnType<typeof resolveVideoFile>>;

/** A frame file request's current row, exact body with placeholders, and both schemas. */
export function resolveVideoFile(live: StagedVideoRequest, videoRows: DerivedVideoRows) {
	const request = live.referenceFiles
		? referencePlaceholderRequest(live)
		: placeholderRequest(live);
	const resolved = resolveDerivedVideo(request, videoRows);
	const schemas = videoRows.schemas(live.key);
	if (!resolved || !schemas) return null;
	if (
		live.referenceFiles &&
		(!isH3LocalReference(resolved.row.key) ||
			resolved.row.references?.wire !== "reference_image_urls" ||
			typeof resolved.body.input.aspect_ratio !== "string" ||
			!/^\d+:\d+$/.test(resolved.body.input.aspect_ratio) ||
			resolved.row.frames?.length ||
			resolved.row.following)
	)
		return null;
	return { row: resolved.row, body: resolved.body, options: resolved.options, schemas };
}

export function frameIntent(live: StagedVideoRequest, resolved: ResolvedVideoFile): FileIntent {
	const { row, body, options } = resolved;
	const roles = (row.frames ?? []).map(({ role }) => role);
	return {
		roles,
		key: live.key,
		snapshot: () => fieldSnapshot("video", row.key, body, options, row.fields),
		contract: videoJobContract(row.key, row.contract, {
			frames: roles,
			shared: sharedFrames(live),
			...(live.referenceFiles && { references: live.slots.length }),
		}),
	};
}

export function frameSubmission(live: StagedVideoRequest, resolved: ResolvedVideoFile) {
	const { body, row } = resolved;
	return {
		...frameIntent(live, resolved),
		send: live.referenceFiles
			? referenceFileSend(live, resolved.schemas, body)
			: frameSend(live, row, resolved.schemas, body),
		claimed: live.handles,
		uploads: live.uploads.map(({ position }) => position),
	};
}
