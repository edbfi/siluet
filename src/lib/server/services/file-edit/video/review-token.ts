import { signedSlots } from "../accepted-binding";
import type { FileScope } from "../draft-review";
import type { LocalMp4Request } from "../local-mp4";
import type { MiniMp4Request } from "../mini-mp4";
import type { MiniWavRequest } from "../mini-wav";
import type { StagedVideoRequest } from "../video-frames";

export type VideoFileRequest =
	| StagedVideoRequest
	| MiniWavRequest
	| LocalMp4Request
	| MiniMp4Request;

export const videoFilePrefix = (live: VideoFileRequest) =>
	"mp4" in live
		? "source-mp41"
		: "miniMp4" in live
			? "mini-mp41"
			: "wav" in live
				? "mini-wav1"
				: live.referenceFiles
					? "h3-reference-file1"
					: "derived-video-file1";

export function videoReviewTokens(mac: (...parts: unknown[]) => string) {
	/**
	 * derived-video-file-review-v1 signs what a frame submit carries, so a claimed Review replays
	 * without its row: the ordered slots, the operation key and the draft as submitted.
	 */
	const videoSignature = (id: string, terms: string, scope: FileScope, live: VideoFileRequest) =>
		mac(
			"mp4" in live
				? "source-mp4-review-v1"
				: "miniMp4" in live
					? "mini-mp4-review-v1"
					: "wav" in live
						? "mini-wav-review-v1"
						: live.referenceFiles
							? "h3-reference-file-review-v1"
							: "derived-video-file-review-v1",
			id,
			terms,
			scope.owner,
			scope.session,
			signedSlots(live.slots),
			live.key,
			live.draft,
			1,
			0,
		);
	const videoToken = (id: string, terms: string, scope: FileScope, live: VideoFileRequest) =>
		[videoFilePrefix(live), id, terms, videoSignature(id, terms, scope, live)].join(".");
	return { videoSignature, videoToken };
}
