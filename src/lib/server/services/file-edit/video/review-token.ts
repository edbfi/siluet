import { signedSlots } from "../accepted-binding";
import type { FileScope } from "../draft-review";
import type { LocalMp4Request } from "../local-mp4";
import type { MiniMp4Request } from "../mini-mp4";
import type { MiniWavRequest } from "../mini-wav";
import type { StagedVideoRequest } from "../video-frames";
import type { ExtensionRequest } from "./toapis/extension";

export type VideoFileRequest =
	StagedVideoRequest | MiniWavRequest | LocalMp4Request | MiniMp4Request;

// Only token construction is shared with the offline extension fixtures.
type SigningRequest = VideoFileRequest | ExtensionRequest;

function tokenDomain(live: SigningRequest) {
	if ("extension" in live) return ["extension-mp41", "extension-mp4-review-v1"] as const;
	if ("mp4" in live) return ["source-mp41", "source-mp4-review-v1"] as const;
	if ("miniMp4" in live) return ["mini-mp41", "mini-mp4-review-v1"] as const;
	if ("wav" in live) return ["mini-wav1", "mini-wav-review-v1"] as const;
	return live.referenceFiles
		? (["h3-reference-file1", "h3-reference-file-review-v1"] as const)
		: (["derived-video-file1", "derived-video-file-review-v1"] as const);
}

export const videoFilePrefix = (live: SigningRequest) => tokenDomain(live)[0];

export function videoReviewTokens(mac: (...parts: unknown[]) => string) {
	/**
	 * derived-video-file-review-v1 signs what a frame submit carries, so a claimed Review replays
	 * without its row: the ordered slots, the operation key and the draft as submitted.
	 */
	const videoSignature = (id: string, terms: string, scope: FileScope, live: SigningRequest) =>
		mac(
			tokenDomain(live)[1],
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
	const videoToken = (id: string, terms: string, scope: FileScope, live: SigningRequest) =>
		[videoFilePrefix(live), id, terms, videoSignature(id, terms, scope, live)].join(".");
	return { videoSignature, videoToken };
}
